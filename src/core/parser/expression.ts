import type { Expr, VarExpr } from "../ast.js";
import type { DiagnosticSink } from "../diagnostics.js";
import { isDigit, isIdentChar, type Scanner } from "../lexer.js";
import { parseFormString, parseYenAtExpr } from "./form.js";

/**
 * Pratt parser for Emuera expressions. Binding powers follow
 * OperatorCode.cs: unary > * / % (0x90) > + - (0x80) > << >> (0x70) >
 * > < >= <= (0x65) > == != (0x60) > & | ^ (0x50) > && || ^^ !& !| (0x40) >
 * ternary `? #` (lowest).
 */
const BINARY_POWER: Record<string, number> = {
  "*": 0x90,
  "/": 0x90,
  "%": 0x90,
  "+": 0x80,
  "-": 0x80,
  "<<": 0x70,
  ">>": 0x70,
  ">": 0x65,
  "<": 0x65,
  ">=": 0x65,
  "<=": 0x65,
  "==": 0x60,
  "!=": 0x60,
  "&": 0x50,
  "|": 0x50,
  "^": 0x50,
  "&&": 0x40,
  "||": 0x40,
  "^^": 0x40,
  "!&": 0x40,
  "!|": 0x40,
};

const TERNARY_POWER = 0x05;

/** Longest-match operator read; returns "" if none. */
function peekOperator(sc: Scanner): string {
  const c = sc.cur;
  const two = c + sc.peek();
  switch (two) {
    case "<<":
    case ">>":
    case ">=":
    case "<=":
    case "==":
    case "!=":
    case "&&":
    case "||":
    case "^^":
    case "!&":
    case "!|":
    case "++":
    case "--":
      return two;
    default:
      break;
  }
  if ("+-*/%<>&|^!~?#".includes(c) && c !== "") return c;
  return "";
}

export function errorExpr(sc: Scanner, start: number): Expr {
  return { kind: "error", range: sc.ll.range(start, Math.max(sc.pos, start + 1)) };
}

/**
 * Parse a full expression. On malformed input, emits a diagnostic (unless
 * `lenient`) and returns an error node; never throws. The scanner is left
 * at the first unconsumed character.
 */
export function parseExpression(sc: Scanner, sink: DiagnosticSink, lenient = false, minPower = 0): Expr {
  sc.skipWs();
  const start = sc.pos;
  let left = parseUnary(sc, sink, lenient);
  for (;;) {
    sc.skipWs();
    const op = peekOperator(sc);
    if (op === "" || op === "++" || op === "--") break;
    if (op === "?") {
      if (TERNARY_POWER < minPower) break;
      sc.jump(1);
      const then = parseExpression(sc, sink, lenient, TERNARY_POWER + 1);
      sc.skipWs();
      if (sc.cur !== "#") {
        if (!lenient) sink.add("expressionSyntax", sc.ll.range(start, sc.pos), "ternary '?' without matching '#'");
        return { kind: "ternary", cond: left, then, else: errorExpr(sc, sc.pos), range: sc.ll.range(start, sc.pos) };
      }
      sc.jump(1);
      const els = parseExpression(sc, sink, lenient, TERNARY_POWER);
      left = { kind: "ternary", cond: left, then, else: els, range: sc.ll.range(start, sc.pos) };
      continue;
    }
    const power = BINARY_POWER[op];
    if (power === undefined || power < minPower) break;
    sc.jump(op.length);
    const right = parseExpression(sc, sink, lenient, power + 1);
    left = { kind: "binary", op, left, right, range: sc.ll.range(start, sc.pos) };
  }
  return left;
}

function parseUnary(sc: Scanner, sink: DiagnosticSink, lenient: boolean): Expr {
  sc.skipWs();
  const start = sc.pos;
  const c = sc.cur;
  if (c === "!" || c === "~" || c === "+" || c === "-") {
    const two = peekOperator(sc);
    if (two === "!&" || two === "!|") {
      // binary-only; a unary position `!&` is malformed
      if (!lenient) sink.add("expressionSyntax", sc.ll.range(start, start + 2), `unexpected operator '${two}'`);
      sc.jump(2);
      return errorExpr(sc, start);
    }
    sc.jump(1);
    const operand = parseUnary(sc, sink, lenient);
    return { kind: "unary", op: c, operand, range: sc.ll.range(start, sc.pos) };
  }
  return parsePrimary(sc, sink, lenient);
}

function parsePrimary(sc: Scanner, sink: DiagnosticSink, lenient: boolean): Expr {
  sc.skipWs();
  const start = sc.pos;
  const c = sc.cur;
  if (c === "") {
    if (!lenient) sink.add("expressionSyntax", sc.ll.range(start, start), "expression expected");
    return errorExpr(sc, start);
  }
  if (isDigit(c)) {
    const num = sc.readNumber();
    if (num.bad && !lenient) sink.add("expressionSyntax", sc.ll.range(start, sc.pos), "malformed number literal");
    return { kind: "num", value: num.value, range: sc.ll.range(start, sc.pos) };
  }
  if (c === '"') {
    return readStringLiteral(sc, sink, lenient);
  }
  if (c === "@" && sc.peek() === '"') {
    sc.jump(2);
    // Form-string content is read char-wise in Emuera, unaffected by the
    // enclosing LexEndWith stop characters (e.g. a %...% we are inside of).
    const prevStops = sc.stops;
    sc.stops = "";
    const form = parseFormString(sc, sink, "quote", lenient);
    if (sc.cur === '"') sc.jump(1);
    else if (!lenient) sink.add("unterminatedString", sc.ll.range(start, sc.pos), 'unterminated @"..." string');
    sc.stops = prevStops;
    return { ...form, range: sc.ll.range(start, sc.pos) };
  }
  if (c === "\\" && sc.peek() === "@") {
    // \@cond?then#else\@ is a valid term inside expressions.
    return parseYenAtExpr(sc, sink, lenient);
  }
  if (c === "(") {
    sc.jump(1);
    const inner = parseExpression(sc, sink, lenient);
    sc.skipWs();
    if (sc.cur === ")") sc.jump(1);
    else if (!lenient) sink.add("expressionSyntax", sc.ll.range(start, sc.pos), "missing ')'");
    return inner;
  }
  if (isIdentChar(c)) {
    return parseVarOrCall(sc, sink, lenient);
  }
  if (!lenient) sink.add("expressionSyntax", sc.ll.range(start, start + 1), `unexpected character '${c}'`);
  sc.jump(1);
  return errorExpr(sc, start);
}

function readStringLiteral(sc: Scanner, sink: DiagnosticSink, lenient: boolean): Expr {
  const start = sc.pos;
  sc.jump(1); // opening quote
  let value = "";
  for (;;) {
    const c = sc.raw;
    if (c === "") {
      if (!lenient) sink.add("unterminatedString", sc.ll.range(start, sc.pos), "unterminated string literal");
      break;
    }
    if (c === '"') {
      sc.jump(1);
      break;
    }
    if (c === "\\") {
      sc.jump(1);
      const e = sc.raw;
      if (e === "") {
        if (!lenient) sink.add("unterminatedString", sc.ll.range(start, sc.pos), "escape character at end of line");
        break;
      }
      value += e === "s" ? " " : e === "S" ? "　" : e === "t" ? "\t" : e === "n" ? "\n" : e;
      sc.jump(1);
      continue;
    }
    value += c;
    sc.jump(1);
  }
  return { kind: "str", value, range: sc.ll.range(start, sc.pos) };
}

/** IDENT(...) as funcall, else IDENT(:sub)* as variable. */
export function parseVarOrCall(sc: Scanner, sink: DiagnosticSink, lenient: boolean): Expr {
  const start = sc.pos;
  const name = sc.readIdentifier();
  const identEnd = sc.pos;
  const nameRange = sc.ll.range(start, identEnd);
  // Emuera parses a token stream, so whitespace before `(` or `:` is legal.
  sc.skipWs();
  if (sc.cur === "(") {
    sc.jump(1);
    const args = parseArgList(sc, sink, lenient, ")");
    sc.skipWs();
    if (sc.is(")")) sc.jump(1);
    else if (!lenient) sink.add("expressionSyntax", sc.ll.range(start, sc.pos), `missing ')' in call to ${name}()`);
    return { kind: "funcall", name, nameRange, args, range: sc.ll.range(start, sc.pos) };
  }
  const subs: Expr[] = [];
  let end = identEnd;
  for (;;) {
    if (!sc.is(":")) {
      sc.pos = end; // leave trailing whitespace unconsumed
      break;
    }
    sc.jump(1);
    subs.push(parseSubscript(sc, sink, lenient));
    end = sc.pos;
    sc.skipWs();
  }
  return { kind: "var", name, nameRange, subs, range: sc.ll.range(start, end) };
}

/**
 * One `:`-subscript term: bare identifier (variable or CSV name), number,
 * string, or parenthesized expression. Chains stay flat: CFLAG:TARGET:2 is
 * CFLAG[TARGET][2].
 */
function parseSubscript(sc: Scanner, sink: DiagnosticSink, lenient: boolean): Expr {
  sc.skipWs();
  const start = sc.pos;
  const c = sc.cur;
  if (c === "@" && sc.peek() === '"') {
    // @"..." form strings are valid subscripts: CSTR:ARG:@"%ARGS%ハイライト"
    return parsePrimary(sc, sink, lenient);
  }
  if (isDigit(c)) {
    const num = sc.readNumber();
    return { kind: "num", value: num.value, range: sc.ll.range(start, sc.pos) };
  }
  if (c === '"') return readStringLiteral(sc, sink, lenient);
  if (c === "(") {
    sc.jump(1);
    const inner = parseExpression(sc, sink, lenient);
    sc.skipWs();
    if (sc.cur === ")") sc.jump(1);
    else if (!lenient) sink.add("expressionSyntax", sc.ll.range(start, sc.pos), "missing ')' in subscript");
    return inner;
  }
  if (isIdentChar(c)) {
    const ns = sc.pos;
    const name = sc.readIdentifier();
    const nameEnd = sc.pos;
    if (sc.cur === "(") {
      // A subscript term may itself be a function call: VAR:GETNUM(EXP, "x")
      sc.jump(1);
      const args = parseArgList(sc, sink, lenient, ")");
      sc.skipWs();
      if (sc.is(")")) sc.jump(1);
      else if (!lenient) sink.add("expressionSyntax", sc.ll.range(ns, sc.pos), `missing ')' in call to ${name}()`);
      return { kind: "funcall", name, nameRange: sc.ll.range(ns, nameEnd), args, range: sc.ll.range(ns, sc.pos) };
    }
    return { kind: "var", name, nameRange: sc.ll.range(ns, sc.pos), subs: [], range: sc.ll.range(ns, sc.pos) };
  }
  if (!lenient) sink.add("expressionSyntax", sc.ll.range(start, start + 1), "subscript expected after ':'");
  return errorExpr(sc, start);
}

/**
 * Comma-separated argument list, stopping at `close` (not consumed) or EOL.
 * Omitted arguments (`F(a,,b)`) yield null entries.
 */
export function parseArgList(sc: Scanner, sink: DiagnosticSink, lenient: boolean, close: string): (Expr | null)[] {
  const args: (Expr | null)[] = [];
  sc.skipWs();
  if (sc.cur === close || sc.eos) return args;
  for (;;) {
    sc.skipWs();
    if (sc.cur === "," || sc.cur === close || sc.eos) {
      args.push(null);
    } else {
      args.push(parseExpression(sc, sink, lenient));
    }
    sc.skipWs();
    if (sc.cur === ",") {
      sc.jump(1);
      continue;
    }
    break;
  }
  return args;
}

/** LHS of an assignment line: a variable term. Returns null if not a var. */
export function parseAssignTarget(sc: Scanner, sink: DiagnosticSink): VarExpr | null {
  sc.skipWs();
  if (!isIdentChar(sc.cur)) return null;
  const expr = parseVarOrCall(sc, sink, true);
  return expr.kind === "var" ? expr : null;
}
