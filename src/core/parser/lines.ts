import type { CommandDef } from "../../builtins/types.js";
import type {
  AttrKind,
  AttrLine,
  Expr,
  FuncDeclLine,
  FuncParam,
  LineNode,
  StmtLine,
} from "../ast.js";
import { DiagnosticSink } from "../diagnostics.js";
import { isIdentChar, Scanner } from "../lexer.js";
import { type LogicalLine, normalizeName } from "../text.js";
import { parseArgList, parseAssignTarget, parseExpression, parseVarOrCall } from "./expression.js";
import { parseFormString } from "./form.js";
import { parseStmtArgs } from "./statement.js";

export interface ClassifyContext {
  sink: DiagnosticSink;
  lookupCommand: (upperName: string) => CommandDef | undefined;
  /** Resolve a variable's type for `=` RHS disambiguation (FORM vs expr). */
  lookupVarType: (upperName: string) => "int" | "str" | undefined;
  /** ERH header files allow #DEFINE and treat #DIM as globals. */
  isErh: boolean;
}

const ATTR_KINDS: ReadonlySet<string> = new Set([
  "SINGLE",
  "LATER",
  "PRI",
  "ONLY",
  "FUNCTION",
  "FUNCTIONS",
  "LOCALSIZE",
  "LOCALSSIZE",
  "DIM",
  "DIMS",
  "DEFINE",
]);

const DIM_KEYWORDS: ReadonlySet<string> = new Set([
  "DYNAMIC",
  "STATIC",
  "GLOBAL",
  "SAVEDATA",
  "CHARADATA",
  "CONST",
  "REF",
]);

const ASSIGN_OPS = [
  "'=",
  "<<=",
  ">>=",
  "+=",
  "-=",
  "*=",
  "/=",
  "%=",
  "&=",
  "|=",
  "^=",
  "==",
  "=",
  "++",
  "--",
] as const;

/**
 * Classify one enabled logical line. Preprocessor `[...]` lines are handled
 * by the caller (they gate the disabled state). Returns null for blank /
 * comment-only lines.
 */
export function classifyLine(ll: LogicalLine, ctx: ClassifyContext): LineNode | null {
  const sc = new Scanner(ll);
  sc.skipWs();
  if (sc.eos) return null;
  const line = ll.segments[0].line;
  const base = { ll, line };
  const sink = ctx.sink;
  const c = sc.cur;

  if (c === "#") return parseAttrLine(sc, ctx, base);

  if (c === "$") {
    sc.jump(1);
    const start = sc.pos;
    const name = sc.readIdentifier();
    if (name.length === 0) {
      sink.add("uninterpretableLine", ll.fullRange(), "invalid label name");
      return { kind: "error", ...base };
    }
    const nameRange = ll.range(start, sc.pos);
    sc.skipWs();
    if (!sc.eos) sink.add("labelWithArgs", ll.range(sc.pos, ll.text.length), "content after $label is ignored");
    return { kind: "label", name, nameRange, ...base };
  }

  if (c === "@") return parseFuncDecl(sc, ctx, base);

  if (c === "+" || c === "-") {
    const op = c + sc.peek();
    if (op === "++" || op === "--") {
      sc.jump(2);
      sc.skipWs();
      const target = parseAssignTarget(sc, sink);
      if (!target) {
        sink.add("uninterpretableLine", ll.fullRange(), `${op} must be followed by a variable`);
        return { kind: "error", ...base };
      }
      return { kind: "incdec", op, target, ...base };
    }
    sink.add(
      "uninterpretableLine",
      ll.range(sc.pos, sc.pos + 1),
      `line starts with '${c}' but is not an increment/decrement`,
    );
    return { kind: "error", ...base };
  }

  if (!isIdentChar(c)) {
    sink.add("uninterpretableLine", ll.range(sc.pos, sc.pos + 1), `line starts with invalid character '${c}'`);
    return { kind: "error", ...base };
  }

  // Command statement?
  const wordStart = sc.pos;
  const word = sc.readIdentifier();
  const cmd = ctx.lookupCommand(normalizeName(word));
  if (cmd) {
    const nameRange = ll.range(wordStart, sc.pos);
    if (!sc.eos) {
      const after = sc.cur;
      if (after !== " " && after !== "\t" && after !== ";" && after !== "　") {
        sink.add(
          "noSpaceAfterCommand",
          ll.range(sc.pos, sc.pos + 1),
          `command ${cmd.name} must be followed by a space or tab`,
        );
        return { kind: "error", ...base };
      }
      sc.jump(1); // Emuera consumes exactly one separator character
    }
    const args = parseStmtArgs(sc, sink, cmd);
    const stmt: StmtLine = { kind: "stmt", command: cmd, nameRange, args, ...base };
    return stmt;
  }

  // Assignment line.
  sc.pos = wordStart;
  return parseAssignLine(sc, ctx, base);
}

type Base = { ll: LogicalLine; line: number };

function parseAssignLine(sc: Scanner, ctx: ClassifyContext, base: Base): LineNode {
  const { sink } = ctx;
  const ll = sc.ll;
  const target = parseAssignTarget(sc, sink);
  if (!target) {
    sink.add("uninterpretableLine", ll.fullRange(), "cannot interpret line (not a command or assignment)");
    return { kind: "error", ...base };
  }
  sc.skipWs();
  const opStart = sc.pos;
  let op = "";
  for (const candidate of ASSIGN_OPS) {
    if (sc.startsWith(candidate)) {
      op = candidate;
      break;
    }
  }
  if (op === "") {
    sink.add("invalidAssignment", ll.range(opStart, opStart + 1), "expected an assignment operator");
    return { kind: "error", ...base };
  }
  sc.jump(op.length);
  const opRange = ll.range(opStart, opStart + op.length);
  if (op === "==") op = "="; // Emuera tolerates `==` as assignment (warns)
  if (op === "++" || op === "--") {
    sc.skipWs();
    if (!sc.eos) sink.add("invalidAssignment", ll.range(sc.pos, ll.text.length), `unexpected content after ${op}`);
    return { kind: "incdec", op, target, ...base };
  }

  let rhs: Expr | null = null;
  let rest: Expr[] | undefined;
  if (op === "=") {
    const type = resolveTargetType(target.name, ctx);
    if (type === "str") {
      sc.skipHalfSpace();
      rhs = parseFormString(sc, sink, "eol");
    } else if (type === "int") {
      const list = parseRhsList(sc, ctx, base);
      rhs = list[0] ?? null;
      if (list.length > 1) rest = list.slice(1);
    } else {
      // Unknown type: try as expression; fall back to FORM text silently. A
      // clean first term followed by a comma is a numeric array-range
      // assignment (`VAR:i = a, b, c`), not a FORM string.
      const save = sc.pos;
      const probe = new DiagnosticSink();
      const expr = parseExpression(sc, probe, true);
      sc.skipWs();
      if (probe.items.length === 0 && expr.kind !== "error" && (sc.eos || sc.cur === ",")) {
        sc.pos = save;
        const list = parseRhsList(sc, ctx, base);
        rhs = list[0] ?? null;
        if (list.length > 1) rest = list.slice(1);
      } else {
        sc.pos = save;
        sc.skipHalfSpace();
        rhs = parseFormString(sc, sink, "eol", true);
      }
    }
  } else if (op === "'=") {
    rhs = parseRhsExpr(sc, ctx, base); // string expression
  } else {
    rhs = parseRhsExpr(sc, ctx, base);
  }
  return { kind: "assign", target, op, opRange, rhs, rest, ...base };
}

/**
 * Parse the RHS of a numeric assignment as a comma list (array range assignment:
 * `A:0 = 1, 2, 3`), tolerating a trailing comma. Returns every value in order
 * (empty on a missing RHS); the caller treats [0] as `rhs` and the rest as
 * `AssignLine.rest`.
 */
function parseRhsList(sc: Scanner, ctx: ClassifyContext, base: Base): Expr[] {
  sc.skipWs();
  if (sc.eos) {
    ctx.sink.add("invalidAssignment", base.ll.fullRange(), "assignment without a right-hand side");
    return [];
  }
  const list: Expr[] = [parseExpression(sc, ctx.sink)];
  sc.skipWs();
  while (sc.cur === ",") {
    sc.jump(1);
    sc.skipWs();
    if (sc.eos) break;
    list.push(parseExpression(sc, ctx.sink));
    sc.skipWs();
  }
  if (!sc.eos) {
    ctx.sink.add("expressionSyntax", base.ll.range(sc.pos, base.ll.text.length), "unexpected trailing characters");
  }
  return list;
}

function parseRhsExpr(sc: Scanner, ctx: ClassifyContext, base: Base): Expr | null {
  return parseRhsList(sc, ctx, base)[0] ?? null;
}

function resolveTargetType(name: string, ctx: ClassifyContext): "int" | "str" | undefined {
  return ctx.lookupVarType(normalizeName(name));
}

function parseFuncDecl(sc: Scanner, ctx: ClassifyContext, base: Base): FuncDeclLine {
  const { sink } = ctx;
  const ll = sc.ll;
  sc.jump(1); // @
  const start = sc.pos;
  const name = sc.readIdentifier();
  if (name.length === 0) {
    sink.add("invalidFuncDecl", ll.fullRange(), "function name is missing or invalid");
    return { kind: "func-decl", name: "<error>", nameRange: ll.range(start, start), params: [], invalid: true, ...base };
  }
  const nameRange = ll.range(start, sc.pos);
  const params: FuncParam[] = [];
  sc.skipWs();

  // Optional [sub, names] block (rarely used; tolerated and skipped).
  if (sc.cur === "[") {
    sc.jump(1);
    parseArgList(sc, sink, true, "]");
    if (sc.is("]")) sc.jump(1);
    else sink.add("invalidFuncDecl", ll.range(sc.pos, sc.pos + 1), "missing ']' in function declaration");
    sc.skipWs();
  }

  let close = "";
  if (sc.cur === ",") {
    sc.jump(1);
  } else if (sc.cur === "(") {
    sc.jump(1);
    close = ")";
  } else if (!sc.eos) {
    sink.add("invalidFuncDecl", ll.range(sc.pos, ll.text.length), "malformed argument list in function declaration");
    return { kind: "func-decl", name, nameRange, params, invalid: true, ...base };
  }

  if (sc.cur !== "" || close !== "") {
    for (;;) {
      sc.skipWs();
      if (sc.eos || (close !== "" && sc.is(close))) break;
      const t = parseVarOrCall(sc, sink, false);
      if (t.kind !== "var") {
        sink.add("invalidFuncDecl", t.range, "function parameters must be assignable variables");
      } else {
        sc.skipWs();
        let def: Expr | null = null;
        if (sc.cur === "=") {
          sc.jump(1);
          def = parseExpression(sc, sink);
        }
        params.push({ target: t, default: def });
      }
      sc.skipWs();
      if (sc.cur === ",") {
        sc.jump(1);
        continue;
      }
      break;
    }
    if (close !== "") {
      if (sc.is(close)) sc.jump(1);
      else sink.add("invalidFuncDecl", ll.range(sc.pos, sc.pos + 1), "missing ')' in function declaration");
    }
    sc.skipWs();
    if (!sc.eos) {
      sink.add("invalidFuncDecl", ll.range(sc.pos, ll.text.length), "unexpected content after parameter list");
    }
  }
  return { kind: "func-decl", name, nameRange, params, ...base };
}

function parseAttrLine(sc: Scanner, ctx: ClassifyContext, base: Base): AttrLine | LineNode {
  const { sink } = ctx;
  const ll = sc.ll;
  sc.jump(1); // #
  const start = sc.pos;
  const word = normalizeName(sc.readIdentifier());
  const attrRange = ll.range(start, sc.pos);
  if (!ATTR_KINDS.has(word) || (word === "DEFINE" && !ctx.isErh)) {
    sink.add("unknownSharpAttr", attrRange, `unknown # attribute '#${word || "?"}'`);
    return { kind: "error", ...base };
  }
  const attr = word as AttrKind;
  const node: AttrLine = { kind: "attr", attr, attrRange, keywords: [], args: [], ...base };

  if (attr === "DIM" || attr === "DIMS") {
    // #DIM [keywords...] NAME [, size...] [= init]
    for (;;) {
      sc.skipWs();
      const ns = sc.pos;
      const ident = sc.readIdentifier();
      if (ident.length === 0) {
        sink.add("invalidSharpLine", ll.fullRange(), `#${attr} requires a variable name`);
        return { kind: "error", ...base };
      }
      if (DIM_KEYWORDS.has(normalizeName(ident))) {
        node.keywords.push(normalizeName(ident));
        continue;
      }
      node.name = ident;
      node.nameRange = ll.range(ns, sc.pos);
      break;
    }
    sc.skipWs();
    if (sc.cur === ",") {
      sc.jump(1);
      for (const e of parseArgList(sc, sink, false, "=")) if (e) node.args.push(e);
      sc.skipWs();
    }
    if (sc.is("=")) {
      sc.jump(1);
      parseExpression(sc, sink, true); // initializer; validated at analysis time
      sc.seekEnd();
    }
    sc.skipWs();
    if (!sc.eos) sink.add("invalidSharpLine", ll.range(sc.pos, ll.text.length), `unexpected content in #${attr}`);
    return node;
  }

  if (attr === "LOCALSIZE" || attr === "LOCALSSIZE") {
    sc.skipWs();
    if (sc.eos) {
      sink.add("invalidSharpLine", ll.fullRange(), `#${attr} requires a size`);
      return { kind: "error", ...base };
    }
    node.args.push(parseExpression(sc, sink));
    return node;
  }

  if (attr === "DEFINE") {
    sc.skipWs();
    const ns = sc.pos;
    const ident = sc.readIdentifier();
    if (ident.length === 0) {
      sink.add("invalidSharpLine", ll.fullRange(), "#DEFINE requires a macro name");
      return { kind: "error", ...base };
    }
    node.name = ident;
    node.nameRange = ll.range(ns, sc.pos);
    sc.seekEnd(); // macro replacement text: kept opaque
    return node;
  }

  // Flag attributes: SINGLE / LATER / PRI / ONLY / FUNCTION / FUNCTIONS
  sc.skipWs();
  if (!sc.eos) sink.add("invalidSharpLine", ll.range(sc.pos, ll.text.length), `unexpected content after #${attr}`);
  return node;
}
