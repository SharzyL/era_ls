import type { AttrLine, Expr, LineNode, ParsedFile, StmtArgs, VarExpr } from "../../core/ast.js";
import type { Range } from "../../core/diagnostics.js";
import { normalizeName, splitPhysicalLines } from "../../core/text.js";
import type { ProjectIndex } from "../../project/index.js";

export const TOKEN_TYPES = [
  "keyword",
  "function",
  "method",
  "variable",
  "parameter",
  "property",
  "enumMember",
  "number",
  "string",
  "comment",
  "macro",
] as const;

export const TOKEN_MODIFIERS = ["declaration", "defaultLibrary"] as const;

export type TokenType = (typeof TOKEN_TYPES)[number];
export type TokenModifier = (typeof TOKEN_MODIFIERS)[number];

export interface SemToken {
  line: number;
  char: number;
  length: number;
  type: TokenType;
  mods?: TokenModifier[];
}

const GOTO_FAMILY = new Set(["GOTO", "TRYGOTO", "TRYCGOTO"]);

/**
 * Semantic tokens for one parsed file. Structured tokens come from the AST;
 * comments are found by a line scan that skips `;` occurring inside string
 * tokens (form text, raw args, string literals), matching Emuera's rule that
 * `;` is only a comment outside string content.
 */
export function computeSemanticTokens(parsed: ParsedFile, text: string, index: ProjectIndex): SemToken[] {
  const tokens: SemToken[] = [];
  const emit = (range: Range, type: TokenType, mods?: TokenModifier[]) => {
    if (range.start.line !== range.end.line) return; // LSP tokens are single-line
    const length = range.end.character - range.start.character;
    if (length <= 0) return;
    tokens.push({ line: range.start.line, char: range.start.character, length, type, mods });
  };

  const walkVar = (v: VarExpr) => {
    emit(v.nameRange, "variable", index.isBuiltinVariable(v.name) ? ["defaultLibrary"] : undefined);
    const family = index.variableCsv(v.name);
    for (const sub of v.subs) {
      if (sub.kind === "var" && sub.subs.length === 0) {
        if (family && index.csvHasName(family, sub.name)) emit(sub.nameRange, "enumMember");
        else walkVar(sub);
      } else {
        walkExpr(sub);
      }
    }
  };

  const walkExpr = (e: Expr): void => {
    switch (e.kind) {
      case "num":
        emit(e.range, "number");
        break;
      case "str":
        emit(e.range, "string");
        break;
      case "form":
        for (const part of e.parts) {
          if (part.kind === "text") emit(part.range, "string");
          else if (part.kind === "percent" || part.kind === "brace") walkExpr(part.expr);
          else {
            walkExpr(part.cond);
            walkExpr(part.then);
            if (part.else) walkExpr(part.else);
          }
        }
        break;
      case "var":
        walkVar(e);
        break;
      case "funcall":
        if (index.isBuiltinMethod(e.name)) emit(e.nameRange, "method", ["defaultLibrary"]);
        else emit(e.nameRange, "function");
        for (const a of e.args) if (a) walkExpr(a);
        break;
      case "unary":
        walkExpr(e.operand);
        break;
      case "binary":
        walkExpr(e.left);
        walkExpr(e.right);
        break;
      case "ternary":
        walkExpr(e.cond);
        walkExpr(e.then);
        walkExpr(e.else);
        break;
      default:
        break;
    }
  };

  const walkArgs = (args: StmtArgs): void => {
    switch (args.kind) {
      case "exprs":
        for (const e of args.exprs) if (e) walkExpr(e);
        break;
      case "raw":
        emit(args.range, "string");
        break;
      case "form":
        walkExpr(args.form);
        break;
      case "forms":
        for (const f of args.forms) walkExpr(f);
        break;
      case "callform":
        walkExpr(args.target);
        for (const a of args.args) if (a) walkExpr(a);
        break;
      case "case":
        for (const c of args.conds) {
          if (c.kind === "to") {
            walkExpr(c.from);
            walkExpr(c.to);
          } else {
            walkExpr(c.expr);
          }
        }
        break;
      default:
        break;
    }
  };

  for (const node of parsed.lines) {
    walkLine(node, emit, walkExpr, walkVar, walkArgs);
  }

  scanComments(text, tokens, emit);

  tokens.sort((a, b) => a.line - b.line || a.char - b.char);
  return dedupeOverlaps(tokens);
}

function walkLine(
  node: LineNode,
  emit: (r: Range, t: TokenType, m?: TokenModifier[]) => void,
  walkExpr: (e: Expr) => void,
  walkVar: (v: VarExpr) => void,
  walkArgs: (a: StmtArgs) => void,
): void {
  switch (node.kind) {
    case "func-decl":
      emit(node.nameRange, "function", ["declaration"]);
      for (const p of node.params) emit(p.target.nameRange, "parameter");
      break;
    case "label":
      emit(node.nameRange, "property", ["declaration"]);
      break;
    case "attr":
      emitAttr(node, emit);
      for (const a of node.args) walkExpr(a);
      break;
    case "stmt": {
      emit(node.nameRange, "keyword");
      if (node.args.kind === "call") {
        const isGoto = GOTO_FAMILY.has(normalizeName(node.command.name));
        if (node.args.target.length > 0) emit(node.args.targetRange, isGoto ? "property" : "function");
        for (const a of node.args.args) if (a) walkExpr(a);
      } else {
        walkArgs(node.args);
      }
      break;
    }
    case "assign":
      walkVar(node.target);
      if (node.rhs) walkExpr(node.rhs);
      break;
    case "incdec":
      walkVar(node.target);
      break;
    default:
      break;
  }
}

function emitAttr(node: AttrLine, emit: (r: Range, t: TokenType, m?: TokenModifier[]) => void): void {
  // Highlight the whole `#DIRECTIVE` token. attrRange covers the keyword after
  // the `#`, which sits one column earlier on the same line.
  emit(
    {
      start: { line: node.attrRange.start.line, character: Math.max(0, node.attrRange.start.character - 1) },
      end: node.attrRange.end,
    },
    "keyword",
  );
  if (!node.nameRange) return;
  if (node.attr === "DEFINE") emit(node.nameRange, "macro", ["declaration"]);
  else if (node.attr === "DIM" || node.attr === "DIMS") emit(node.nameRange, "variable", ["declaration"]);
}

/** Append comment tokens by scanning each physical line outside string spans. */
function scanComments(
  text: string,
  tokens: SemToken[],
  emit: (r: Range, t: TokenType, m?: TokenModifier[]) => void,
): void {
  const stringSpans = new Map<number, Array<[number, number]>>();
  for (const t of tokens) {
    if (t.type !== "string") continue;
    const arr = stringSpans.get(t.line) ?? [];
    arr.push([t.char, t.char + t.length]);
    stringSpans.set(t.line, arr);
  }
  const inString = (line: number, col: number) =>
    (stringSpans.get(line) ?? []).some(([s, e]) => col >= s && col < e);

  for (const pl of splitPhysicalLines(text)) {
    const line = pl.text;
    for (let i = 0; i < line.length; i++) {
      if (line[i] !== ";") continue;
      if (line.startsWith(";!;", i) || line.startsWith(";#;", i)) {
        i += 2;
        continue;
      }
      if (inString(pl.line, i)) continue;
      emit({ start: { line: pl.line, character: i }, end: { line: pl.line, character: line.length } }, "comment");
      break;
    }
  }
}

/** Drop tokens that overlap an earlier one (LSP requires non-overlapping). */
function dedupeOverlaps(sorted: SemToken[]): SemToken[] {
  const out: SemToken[] = [];
  let lastLine = -1;
  let lastEnd = -1;
  for (const t of sorted) {
    if (t.line === lastLine && t.char < lastEnd) continue;
    out.push(t);
    lastLine = t.line;
    lastEnd = t.char + t.length;
  }
  return out;
}
