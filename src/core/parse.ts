import { COMMAND_MAP, EVENT_SET, SYSTEM_FUNC_SET, VARIABLE_MAP } from "../builtins/index.js";
import type { CommandDef } from "../builtins/types.js";
import type {
  AttrLine,
  CallRef,
  Expr,
  FormExpr,
  FuncDeclLine,
  FuncSym,
  LineNode,
  NonLiteralArg,
  ParsedFile,
  StmtLine,
} from "./ast.js";
import { DiagnosticSink, type Range } from "./diagnostics.js";
import { checkBlocks } from "./parser/blocks.js";
import { type ClassifyContext, classifyLine } from "./parser/lines.js";
import { isWhitespaceChar, LogicalLine, normalizeName, type PhysicalLine, splitPhysicalLines } from "./text.js";

export interface ParseOptions {
  /** Treat the file as an ERH header (#DEFINE allowed, #DIM is global). */
  kind?: "erb" | "erh";
  /** Overrides for tests; default to the extracted Emuera builtin tables. */
  lookupCommand?: (upperName: string) => CommandDef | undefined;
  lookupBuiltinVarType?: (upperName: string) => "int" | "str" | undefined;
  isEventName?: (upperName: string) => boolean;
  isSystemName?: (upperName: string) => boolean;
}

const PP_TOKENS = new Set(["SKIPSTART", "SKIPEND", "IF", "ELSEIF", "ELSE", "ENDIF", "IF_DEBUG", "IF_NDEBUG"]);

/** Preprocessor state, mirroring ErbLoader.PPState (fork: nestable). */
class PPState {
  disabled = false;
  private skip = false;
  private readonly matchStack: string[] = [];
  private readonly disabledStack: boolean[] = [];

  add(token: string, sink: DiagnosticSink, range: Range): void {
    switch (token) {
      case "SKIPSTART":
        if (this.skip) {
          sink.add("unmatchedPreprocessor", range, "[SKIPSTART] is already active");
          break;
        }
        this.matchStack.push("SKIPEND");
        this.disabledStack.push(this.disabled);
        this.skip = true;
        this.disabled = true;
        break;
      case "SKIPEND": {
        if (this.matchStack.pop() !== "SKIPEND") {
          sink.add("unmatchedPreprocessor", range, "[SKIPEND] without a matching [SKIPSTART]");
          break;
        }
        this.skip = false;
        this.disabled = this.disabledStack.pop() ?? false;
        break;
      }
      case "IF_DEBUG":
        this.matchStack.push("ELSEIF");
        this.disabledStack.push(this.disabled);
        this.disabled = true; // we analyze as non-debug-mode Emuera
        break;
      case "IF_NDEBUG":
      case "IF": // [IF macro]: macro truth unknown; analyze the branch
        this.matchStack.push("ELSEIF");
        this.disabledStack.push(this.disabled);
        break;
      case "ELSEIF":
        if (this.matchStack.pop() !== "ELSEIF") {
          sink.add("unmatchedPreprocessor", range, "misplaced [ELSEIF]");
          break;
        }
        this.matchStack.push("ELSEIF");
        break;
      case "ELSE":
        if (this.matchStack.pop() !== "ELSEIF") {
          sink.add("unmatchedPreprocessor", range, "misplaced [ELSE]");
          break;
        }
        this.matchStack.push("ENDIF");
        break;
      case "ENDIF": {
        const match = this.matchStack.pop();
        if (match !== "ENDIF" && match !== "ELSEIF") {
          sink.add("unmatchedPreprocessor", range, "[ENDIF] without a matching [IF]");
          break;
        }
        this.disabled = this.disabledStack.pop() ?? false;
        break;
      }
      default:
        sink.add("invalidPreprocessor", range, `unknown preprocessor [${token}]`);
        break;
    }
    if (this.skip) this.disabled = true;
  }

  fileEnd(sink: DiagnosticSink, range: Range): void {
    if (this.matchStack.length > 0) {
      let match = this.matchStack[this.matchStack.length - 1];
      if (match === "ELSEIF") match = "ENDIF";
      sink.add("unmatchedPreprocessor", range, `missing [${match}] at end of file`);
    }
  }
}

export function parseSource(text: string, options: ParseOptions = {}): ParsedFile {
  const sink = new DiagnosticSink();
  const isErh = options.kind === "erh";
  const lookupCommand = options.lookupCommand ?? ((n: string) => COMMAND_MAP.get(n));
  const lookupBuiltinVarType = options.lookupBuiltinVarType ?? ((n: string) => VARIABLE_MAP.get(n)?.type);
  const isEventName = options.isEventName ?? ((n: string) => EVENT_SET.has(n));
  const isSystemName = options.isSystemName ?? ((n: string) => SYSTEM_FUNC_SET.has(n));

  const file: ParsedFile = { lines: [], functions: [], globals: [], defines: [], diagnostics: sink.items };

  let current: FuncSym | null = null;
  /** True while only `#` attribute lines have appeared since the last @decl. */
  let attrsOpen = false;
  /** Contiguous `;` comment lines seen since the last blank/content line. */
  let pendingDoc: string[] = [];

  const ctx: ClassifyContext = {
    sink,
    lookupCommand,
    lookupVarType: (name) => {
      const local = current?.locals.get(name);
      if (local) return local.isStr ? "str" : "int";
      const global = file.globals.find((g) => normalizeName(g.name) === name);
      if (global) return global.isStr ? "str" : "int";
      return lookupBuiltinVarType(name);
    },
    isErh,
  };

  const physical = splitPhysicalLines(text);
  const pp = new PPState();

  const finalizeFunction = (endLine: number) => {
    if (!current) return;
    current.endLine = endLine;
    checkBlocks(current, sink);
    file.functions.push(current);
    current = null;
  };

  let i = 0;
  while (i < physical.length) {
    const pl = physical[i];
    const trimmed = pl.text.trim();
    i++;
    if (trimmed.length === 0) {
      pendingDoc = []; // a blank line breaks the doc-comment block
      continue;
    }
    // A comment-only line joins the pending doc block (comments are otherwise
    // dropped by the lexer, so capture the text here for function docs).
    if (!pp.disabled) {
      const cmt = docCommentText(trimmed);
      if (cmt !== null) {
        pendingDoc.push(cmt);
        continue;
      }
    }

    // Line concatenation is only active on enabled lines (Emuera skips it
    // inside [SKIPSTART] regions).
    let ll: LogicalLine;
    if (!pp.disabled && firstNonWs(pl.text) === "}") {
      sink.add("lineConcatenation", lineRange(pl), "unexpected line-concatenation terminator '}'");
      continue;
    }
    if (!pp.disabled && firstNonWs(pl.text) === "{") {
      if (trimmed !== "{") {
        sink.add("lineConcatenation", lineRange(pl), "a '{' concatenation line must contain nothing but '{'");
        continue;
      }
      const collected: PhysicalLine[] = [];
      let closed = false;
      while (i < physical.length) {
        const inner = physical[i];
        const innerTrim = inner.text.trim();
        i++;
        if (innerTrim === "}") {
          closed = true;
          break;
        }
        if (innerTrim === "{") {
          sink.add("lineConcatenation", lineRange(inner), "unexpected nested '{' inside line concatenation");
          continue;
        }
        if (firstNonWs(inner.text) === "}") {
          sink.add("lineConcatenation", lineRange(inner), "a '}' concatenation line must contain nothing but '}'");
          closed = true;
          break;
        }
        collected.push(inner);
      }
      if (!closed) {
        sink.add("lineConcatenation", lineRange(pl), "line concatenation '{' without a closing '}'");
      }
      if (collected.length === 0) continue;
      ll = LogicalLine.concatenated(collected);
    } else {
      ll = LogicalLine.fromPhysical(pl);
    }

    // Preprocessor [TOKEN] lines gate everything else.
    const fc = firstNonWs(ll.text);
    if (fc === "[" && ll.text[ll.text.indexOf("[") + 1] !== "[") {
      handlePreprocessor(ll, pp, sink);
      continue;
    }
    if (pp.disabled) continue;

    const node = classifyLine(ll, ctx);
    if (!node) continue;
    file.lines.push(node);

    switch (node.kind) {
      case "func-decl": {
        finalizeFunction(node.line - 1);
        current = newFuncSym(node, isEventName, isSystemName, sink);
        current.doc = finalizeDoc(pendingDoc);
        attrsOpen = true;
        break;
      }
      case "attr": {
        handleAttr(node, current, attrsOpen, file, ctx, isEventName, isSystemName);
        break;
      }
      case "label": {
        attrsOpen = false;
        if (!current) {
          sink.add("stmtBeforeFunc", node.nameRange, "$label appears before any function declaration");
          break;
        }
        const key = normalizeName(node.name);
        const prev = current.labels.get(key);
        if (prev) {
          sink.add("duplicateLabel", node.nameRange, `label $${node.name} is already defined in @${current.name}`);
          prev.push(node);
        } else {
          current.labels.set(key, [node]);
        }
        current.body.push(node);
        break;
      }
      default: {
        attrsOpen = false;
        if (isErh) {
          sink.add("erhUnexpectedLine", node.ll.fullRange(), "only #DEFINE/#DIM lines are meaningful in ERH files");
          break;
        }
        if (!current) {
          sink.add("stmtBeforeFunc", node.ll.fullRange(), "statement appears before any function declaration");
          break;
        }
        current.body.push(node);
        if (node.kind === "stmt") registerInlineVar(node, current);
        collectRefs(node, current);
        break;
      }
    }
    // Any content line other than the `@decl` that consumed it ends a doc block.
    if (node.kind !== "func-decl") pendingDoc = [];
  }

  finalizeFunction(physical.length > 0 ? physical[physical.length - 1].line : 0);
  pp.fileEnd(sink, lineRange(physical[physical.length - 1] ?? { line: 0, text: "" }));
  return file;
}

function firstNonWs(text: string): string {
  for (const ch of text) {
    if (!isWhitespaceChar(ch)) return ch;
  }
  return "";
}

/**
 * The text of a comment-only line (leading `;` stripped), or null if the line
 * is not a pure comment. `;!;` / `;#;` are whitespace markers, not comments.
 */
function docCommentText(trimmed: string): string | null {
  if (!trimmed.startsWith(";")) return null;
  if (trimmed.startsWith(";!;") || trimmed.startsWith(";#;")) return null;
  return trimmed.replace(/^;+/, "").replace(/^ /, "");
}

/** Decorative separator lines (`;----`, `;≡≡≡`) carry no documentation. */
const DOC_SEPARATOR = /^[-=*#~_.\s─━—―‐≡＝－＊＃～｜|・<>]+$/;

/** Clean a collected comment block into doc text: drop separators, trim blanks. */
function finalizeDoc(lines: string[]): string | undefined {
  const kept = lines.filter((l) => l.trim() === "" || !DOC_SEPARATOR.test(l));
  while (kept.length && kept[0].trim() === "") kept.shift();
  while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();
  return kept.length ? kept.join("\n") : undefined;
}

function lineRange(pl: PhysicalLine): Range {
  return {
    start: { line: pl.line, character: 0 },
    end: { line: pl.line, character: pl.text.length },
  };
}

function handlePreprocessor(ll: LogicalLine, pp: PPState, sink: DiagnosticSink): void {
  const m = /^\s*\[([^\]\s]*)\s*([^\]\s]*)\s*\](.*)$/u.exec(ll.text);
  if (!m) {
    sink.add("invalidPreprocessor", ll.fullRange(), "malformed [...] preprocessor line");
    return;
  }
  const token = normalizeName(m[1]);
  const arg = m[2];
  if (!PP_TOKENS.has(token)) {
    sink.add("invalidPreprocessor", ll.fullRange(), `unknown preprocessor [${m[1]}]`);
    return;
  }
  const needsArg = token === "IF" || token === "ELSEIF";
  if (needsArg && arg.length === 0) {
    sink.add("invalidPreprocessor", ll.fullRange(), `[${token}] requires a macro argument`);
  } else if (!needsArg && arg.length > 0) {
    sink.add("invalidPreprocessor", ll.fullRange(), `[${token}] takes no argument`);
  }
  if (m[3].trim().length > 0) {
    sink.add("junkAfterPreprocessor", ll.fullRange(), `content after [${token}] is ignored`);
  }
  pp.add(token, sink, ll.fullRange());
}

function newFuncSym(
  decl: FuncDeclLine,
  isEventName: (n: string) => boolean,
  isSystemName: (n: string) => boolean,
  sink: DiagnosticSink,
): FuncSym {
  const upper = normalizeName(decl.name);
  const isEvent = isEventName(upper);
  if (isEvent && decl.params.length > 0) {
    sink.add("eventFuncWithParams", decl.nameRange, `event function @${decl.name} cannot take parameters`);
  }
  void isSystemName; // used by attr validation via FuncSym.attrs later (M2)
  return {
    name: decl.name,
    nameRange: decl.nameRange,
    decl,
    attrs: { isMethod: false, methodType: null, isPri: false, isLater: false, isSingle: false, isOnly: false },
    locals: new Map(),
    labels: new Map(),
    body: [],
    calls: [],
    gotos: [],
    varRefs: [],
    dynamicCallPrefixes: [],
    startLine: decl.line,
    endLine: decl.line,
  };
}

function handleAttr(
  node: AttrLine,
  current: FuncSym | null,
  attrsOpen: boolean,
  file: ParsedFile,
  ctx: ClassifyContext,
  isEventName: (n: string) => boolean,
  isSystemName: (n: string) => boolean,
): void {
  const sink = ctx.sink;
  // ERH top-level: #DEFINE and #DIM(S) declare globals.
  if (ctx.isErh && !current) {
    if (node.attr === "DEFINE" && node.name && node.nameRange) {
      file.defines.push({ name: node.name, nameRange: node.nameRange, line: node.line });
    } else if ((node.attr === "DIM" || node.attr === "DIMS") && node.name && node.nameRange) {
      file.globals.push({
        name: node.name,
        nameRange: node.nameRange,
        isStr: node.attr === "DIMS",
        keywords: node.keywords,
        line: node.line,
      });
    } else {
      sink.add("invalidSharpLine", node.attrRange, `#${node.attr} is not valid at ERH top level`);
    }
    return;
  }

  if (!current || !attrsOpen) {
    sink.add("sharpOutsidePlace", node.attrRange, "# lines are only allowed directly after a function declaration");
    return;
  }

  const a = current.attrs;
  const upper = normalizeName(current.name);
  const isEvent = isEventName(upper);
  const isSystem = isEvent || isSystemName(upper);
  switch (node.attr) {
    case "FUNCTION":
    case "FUNCTIONS": {
      const type = node.attr === "FUNCTIONS" ? "str" : "int";
      if (/^[0-9]/.test(current.name)) {
        sink.add("invalidSharpLine", node.attrRange, `#${node.attr} cannot be used on a function whose name starts with a digit`);
        break;
      }
      if (isSystem) {
        sink.add("invalidSharpLine", node.attrRange, `#${node.attr} cannot be used on system function @${current.name}`);
        break;
      }
      if (a.isMethod) {
        sink.add("attrConflict", node.attrRange, `@${current.name} already has #FUNCTION${a.methodType === "str" ? "S" : ""}`);
        break;
      }
      a.isMethod = true;
      a.methodType = type;
      if (a.isPri || a.isLater || a.isSingle || a.isOnly) {
        sink.add("attrConflict", node.attrRange, "#PRI/#LATER/#SINGLE/#ONLY have no effect on #FUNCTION methods");
        a.isPri = a.isLater = a.isSingle = a.isOnly = false;
      }
      break;
    }
    case "PRI":
    case "LATER":
    case "SINGLE":
    case "ONLY": {
      if (a.isMethod) {
        sink.add("attrConflict", node.attrRange, `#${node.attr} has no effect on #FUNCTION methods`);
        break;
      }
      if (!isEvent) {
        sink.add("attrConflict", node.attrRange, `#${node.attr} has no effect outside event functions`);
        break;
      }
      const key = node.attr === "PRI" ? "isPri" : node.attr === "LATER" ? "isLater" : node.attr === "SINGLE" ? "isSingle" : "isOnly";
      if (a[key]) {
        sink.add("attrConflict", node.attrRange, `#${node.attr} is duplicated`);
        break;
      }
      if (a.isOnly) {
        sink.add("attrConflict", node.attrRange, `#${node.attr} has no effect when #ONLY is set`);
        break;
      }
      a[key] = true;
      if (node.attr === "ONLY" && (a.isPri || a.isLater || a.isSingle)) {
        sink.add("attrConflict", node.attrRange, "#PRI/#LATER/#SINGLE are ignored because #ONLY is set");
        a.isPri = a.isLater = a.isSingle = false;
      }
      if ((node.attr === "PRI" && a.isLater) || (node.attr === "LATER" && a.isPri)) {
        sink.add("attrConflict", node.attrRange, "#PRI and #LATER are both set (this function will be called twice)");
      }
      break;
    }
    case "DIM":
    case "DIMS": {
      if (!node.name || !node.nameRange) break;
      const key = normalizeName(node.name);
      if (current.locals.has(key)) {
        sink.add("duplicateLocalVar", node.nameRange, `variable ${node.name} is already declared`);
        break;
      }
      current.locals.set(key, {
        name: node.name,
        nameRange: node.nameRange,
        isStr: node.attr === "DIMS",
        keywords: node.keywords,
        line: node.line,
      });
      break;
    }
    case "LOCALSIZE":
    case "LOCALSSIZE":
      if (isEvent) {
        sink.add("attrConflict", node.attrRange, `#${node.attr} is ignored in event functions`);
      }
      break;
    case "DEFINE":
      sink.add("invalidSharpLine", node.attrRange, "#DEFINE is only valid in ERH header files");
      break;
    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// Reference collection
// ---------------------------------------------------------------------------

const GOTO_COMMANDS = /GOTO/;

/**
 * VARI/VARS declare a function-local variable inline (Emuera scoped-variable
 * instructions). Register the declared name so later uses resolve.
 */
function registerInlineVar(node: StmtLine, func: FuncSym): void {
  const cmd = normalizeName(node.command.name);
  if (cmd !== "VARI" && cmd !== "VARS") return;
  if (node.args.kind !== "exprs") return;
  const first = node.args.exprs[0];
  if (first?.kind !== "var") return;
  const key = normalizeName(first.name);
  if (func.locals.has(key)) return;
  func.locals.set(key, {
    name: first.name,
    nameRange: first.nameRange,
    isStr: cmd === "VARS",
    keywords: [],
    line: node.line,
  });
}

function collectRefs(node: LineNode, func: FuncSym): void {
  switch (node.kind) {
    case "stmt":
      collectStmtRefs(node, func);
      break;
    case "assign":
      collectExprRefs(node.target, func);
      if (node.rhs) collectExprRefs(node.rhs, func);
      break;
    case "incdec":
      collectExprRefs(node.target, func);
      break;
    default:
      break;
  }
}

function collectStmtRefs(node: StmtLine, func: FuncSym): void {
  const cmdName = normalizeName(node.command.name);
  const args = node.args;
  switch (args.kind) {
    case "call": {
      if (args.target.length > 0) {
        const ref: CallRef = {
          name: args.target,
          nameRange: args.targetRange,
          via: cmdName,
          tolerant: cmdName.startsWith("TRY"),
          dynamic: false,
          stringArgs: stringArgsOf(args.args),
          nonLiteralArgs: nonLiteralArgIndices(args.args),
        };
        if (GOTO_COMMANDS.test(cmdName)) func.gotos.push(ref);
        else func.calls.push(ref);
      }
      for (const a of args.args) if (a) collectExprRefs(a, func);
      break;
    }
    case "callform": {
      const literal = formLiteralText(args.target);
      if (literal !== null && literal.length > 0) {
        const ref: CallRef = {
          name: literal,
          nameRange: args.target.range,
          via: cmdName,
          tolerant: cmdName.startsWith("TRY"),
          dynamic: false,
          stringArgs: stringArgsOf(args.args),
          nonLiteralArgs: nonLiteralArgIndices(args.args),
        };
        if (GOTO_COMMANDS.test(cmdName)) func.gotos.push(ref);
        else func.calls.push(ref);
      } else {
        // Dynamic CALL/JUMP target: record its static prefix so the callee
        // family is treated as reachable (GOTO targets are labels, not funcs).
        if (!GOTO_COMMANDS.test(cmdName)) {
          const prefix = formLeadingText(args.target);
          if (prefix) func.dynamicCallPrefixes.push(prefix);
        }
        collectFormRefs(args.target, func);
      }
      for (const a of args.args) if (a) collectExprRefs(a, func);
      break;
    }
    case "exprs":
      for (const e of args.exprs) if (e) collectExprRefs(e, func);
      break;
    case "form":
      collectFormRefs(args.form, func);
      break;
    case "forms":
      for (const f of args.forms) collectFormRefs(f, func);
      break;
    case "case":
      for (const c of args.conds) {
        if (c.kind === "value" || c.kind === "is") collectExprRefs(c.expr, func);
        else {
          collectExprRefs(c.from, func);
          collectExprRefs(c.to, func);
        }
      }
      break;
    default:
      break;
  }
}

/** Direct string-literal arguments of a call (for SELECTCASE-dispatch jumps). */
function stringArgsOf(args: (Expr | null)[]): { value: string; range: Range }[] {
  const out: { value: string; range: Range }[] = [];
  for (const a of args) if (a?.kind === "str") out.push({ value: a.value, range: a.range });
  return out;
}

/** Non-literal arguments with their static prefix (for dispatch enumerability). */
function nonLiteralArgIndices(args: (Expr | null)[]): NonLiteralArg[] {
  const out: NonLiteralArg[] = [];
  args.forEach((a, i) => {
    if (a && (a.kind === "str" || a.kind === "num")) return; // a plain literal
    out.push({ index: i, prefix: a?.kind === "form" ? formPrefix(a) : null });
  });
  return out;
}

/** Exact leading literal text of a FORM string, before the first interpolation. */
function formPrefix(form: FormExpr): string | null {
  const first = form.parts[0];
  return first?.kind === "text" && first.text.length > 0 ? first.text : null;
}

/** If the FORM target is pure literal text (no interpolation), return it. */
function formLiteralText(form: FormExpr): string | null {
  let out = "";
  for (const p of form.parts) {
    if (p.kind !== "text") return null;
    out += p.text;
  }
  return out.trim();
}

/** The literal text before the first interpolation of a FORM target, if any. */
function formLeadingText(form: FormExpr): string {
  const first = form.parts[0];
  return first?.kind === "text" ? first.text.trim() : "";
}

function collectExprRefs(expr: Expr, func: FuncSym): void {
  switch (expr.kind) {
    case "var": {
      func.varRefs.push({ name: expr.name, nameRange: expr.nameRange, subs: expr.subs });
      for (const sub of expr.subs) {
        // A bare identifier subscript may be a CSV name / constant; it is
        // resolved against the parent variable at analysis time, not here.
        if (sub.kind === "var" && sub.subs.length === 0) continue;
        collectExprRefs(sub, func);
      }
      break;
    }
    case "funcall": {
      func.calls.push({
        name: expr.name,
        nameRange: expr.nameRange,
        via: "expr",
        tolerant: false,
        dynamic: false,
        stringArgs: stringArgsOf(expr.args),
        nonLiteralArgs: nonLiteralArgIndices(expr.args),
      });
      for (const a of expr.args) if (a) collectExprRefs(a, func);
      break;
    }
    case "unary":
      collectExprRefs(expr.operand, func);
      break;
    case "binary":
      collectExprRefs(expr.left, func);
      collectExprRefs(expr.right, func);
      break;
    case "ternary":
      collectExprRefs(expr.cond, func);
      collectExprRefs(expr.then, func);
      collectExprRefs(expr.else, func);
      break;
    case "form":
      collectFormRefs(expr, func);
      break;
    default:
      break;
  }
}

function collectFormRefs(form: FormExpr, func: FuncSym): void {
  for (const part of form.parts) {
    switch (part.kind) {
      case "percent":
      case "brace":
        collectExprRefs(part.expr, func);
        break;
      case "yenat":
        collectExprRefs(part.cond, func);
        collectFormRefs(part.then, func);
        if (part.else) collectFormRefs(part.else, func);
        break;
      default:
        break;
    }
  }
}
