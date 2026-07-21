import type { CommandDef } from "../builtins/types.js";
import type { Diagnostic, Range } from "./diagnostics.js";
import type { LogicalLine } from "./text.js";

// ---------------------------------------------------------------------------
// Expressions
// ---------------------------------------------------------------------------

export type Expr =
  | NumExpr
  | StrExpr
  | FormExpr
  | VarExpr
  | FuncallExpr
  | UnaryExpr
  | BinaryExpr
  | TernaryExpr
  | ErrorExpr;

export interface NumExpr {
  kind: "num";
  value: bigint;
  range: Range;
}

/** Plain "..." string literal. */
export interface StrExpr {
  kind: "str";
  value: string;
  range: Range;
}

/** FORM string: @"...", command FORM arguments, string assignment RHS. */
export interface FormExpr {
  kind: "form";
  parts: FormPart[];
  range: Range;
}

export type FormPart =
  | { kind: "text"; text: string; range: Range }
  | { kind: "percent"; expr: Expr; range: Range } // %expr[,width[,align]]%
  | { kind: "brace"; expr: Expr; range: Range } // {expr[,width[,align]]}
  | { kind: "yenat"; cond: Expr; then: FormExpr; else: FormExpr | null; range: Range }; // \@cond?a#b\@

/** NAME(:sub)* — builtin/local/global variable or CSV-named access. */
export interface VarExpr {
  kind: "var";
  name: string;
  nameRange: Range;
  subs: Expr[];
  range: Range;
}

/** NAME(args) — builtin method or user-defined #FUNCTION(S) call. */
export interface FuncallExpr {
  kind: "funcall";
  name: string;
  nameRange: Range;
  args: (Expr | null)[];
  range: Range;
}

export interface UnaryExpr {
  kind: "unary";
  op: string;
  operand: Expr;
  range: Range;
}

export interface BinaryExpr {
  kind: "binary";
  op: string;
  left: Expr;
  right: Expr;
  range: Range;
}

/** cond ? then # else */
export interface TernaryExpr {
  kind: "ternary";
  cond: Expr;
  then: Expr;
  else: Expr;
  range: Range;
}

export interface ErrorExpr {
  kind: "error";
  range: Range;
}

/** A bare identifier subscript that may be a CSV name (e.g. TALENT:器用). */
export function walkExpr(expr: Expr, cb: (e: Expr) => void): void {
  cb(expr);
  switch (expr.kind) {
    case "var":
      for (const s of expr.subs) walkExpr(s, cb);
      break;
    case "funcall":
      for (const a of expr.args) if (a) walkExpr(a, cb);
      break;
    case "unary":
      walkExpr(expr.operand, cb);
      break;
    case "binary":
      walkExpr(expr.left, cb);
      walkExpr(expr.right, cb);
      break;
    case "ternary":
      walkExpr(expr.cond, cb);
      walkExpr(expr.then, cb);
      walkExpr(expr.else, cb);
      break;
    case "form":
      walkForm(expr, cb);
      break;
    default:
      break;
  }
}

export function walkForm(form: FormExpr, cb: (e: Expr) => void): void {
  for (const part of form.parts) {
    switch (part.kind) {
      case "percent":
      case "brace":
        walkExpr(part.expr, cb);
        break;
      case "yenat":
        walkExpr(part.cond, cb);
        walkForm(part.then, cb);
        if (part.else) walkForm(part.else, cb);
        break;
      default:
        break;
    }
  }
}

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

export type LineNode =
  | FuncDeclLine
  | LabelLine
  | AttrLine
  | PreprocessorLine
  | StmtLine
  | AssignLine
  | IncDecLine
  | ErrorLine;

interface LineBase {
  ll: LogicalLine;
  /** Physical line of the first segment (sort key / block reporting). */
  line: number;
}

/** @FUNC, ARG, ARGS:1 ... */
export interface FuncDeclLine extends LineBase {
  kind: "func-decl";
  name: string;
  nameRange: Range;
  /** Parsed parameter list; null entries where parsing failed. */
  params: FuncParam[];
  invalid?: boolean;
}

export interface FuncParam {
  target: VarExpr;
  default: Expr | null;
  byRef?: boolean;
}

/** $label */
export interface LabelLine extends LineBase {
  kind: "label";
  name: string;
  nameRange: Range;
}

export type AttrKind =
  | "SINGLE"
  | "LATER"
  | "PRI"
  | "ONLY"
  | "FUNCTION"
  | "FUNCTIONS"
  | "LOCALSIZE"
  | "LOCALSSIZE"
  | "DIM"
  | "DIMS"
  | "DEFINE";

/** #DIM name, #FUNCTION, #DEFINE (ERH) ... */
export interface AttrLine extends LineBase {
  kind: "attr";
  attr: AttrKind;
  attrRange: Range;
  /** For DIM/DIMS/DEFINE: declared name. */
  name?: string;
  nameRange?: Range;
  /** For DIM/DIMS: keywords like DYNAMIC/SAVEDATA/CHARADATA/GLOBAL/CONST/REF. */
  keywords: string[];
  /** For DIM/DIMS: array sizes; for LOCALSIZE: the size expression. */
  args: Expr[];
}

/** [SKIPSTART] etc. */
export interface PreprocessorLine extends LineBase {
  kind: "pp";
  token: string;
  arg?: string;
}

/** COMMAND args */
export interface StmtLine extends LineBase {
  kind: "stmt";
  command: CommandDef;
  nameRange: Range;
  args: StmtArgs;
}

export type StmtArgs =
  | { kind: "none" }
  | { kind: "exprs"; exprs: (Expr | null)[] }
  | { kind: "raw"; text: string; range: Range }
  | { kind: "form"; form: FormExpr }
  | { kind: "forms"; forms: FormExpr[] }
  | { kind: "call"; target: string; targetRange: Range; args: (Expr | null)[] }
  | { kind: "callform"; target: FormExpr; args: (Expr | null)[] }
  | { kind: "case"; conds: CaseCond[] }
  | { kind: "unparsed"; range: Range };

export type CaseCond =
  | { kind: "value"; expr: Expr }
  | { kind: "to"; from: Expr; to: Expr }
  | { kind: "is"; op: string; expr: Expr };

/** VAR:sub op expr / VAR:sub = form-string */
export interface AssignLine extends LineBase {
  kind: "assign";
  target: VarExpr;
  op: string;
  opRange: Range;
  /** null for `++` / `--` postfix or malformed RHS. */
  rhs: Expr | null;
  /**
   * Extra values of an array-range assignment (`VAR:i = a, b, c`): the 2nd..Nth
   * comma-separated RHS terms (`rhs` is the 1st). Present only when the RHS is a
   * numeric comma list; absent for a single value or a FORM-string assignment.
   */
  rest?: Expr[];
}

/** ++VAR / --VAR */
export interface IncDecLine extends LineBase {
  kind: "incdec";
  op: "++" | "--";
  target: VarExpr;
}

export interface ErrorLine extends LineBase {
  kind: "error";
}

// ---------------------------------------------------------------------------
// File-level symbols
// ---------------------------------------------------------------------------

export interface LocalVar {
  name: string;
  nameRange: Range;
  isStr: boolean;
  keywords: string[];
  line: number;
}

export interface FuncAttrs {
  isMethod: boolean;
  methodType: "int" | "str" | null;
  isPri: boolean;
  isLater: boolean;
  isSingle: boolean;
  isOnly: boolean;
}

/** A call site (CALL/JUMP/GOTO family or user funcall in an expression). */
export interface CallRef {
  name: string;
  nameRange: Range;
  /** Command that produced it, or "expr" for expression funcalls. */
  via: string;
  /** TRY variants tolerate a missing target. */
  tolerant: boolean;
  /** FORM variants (dynamic name) — never resolvable statically. */
  dynamic: boolean;
  /** Direct string-literal arguments (for SELECTCASE-dispatch navigation). */
  stringArgs: { value: string; range: Range }[];
  /**
   * Arguments that are not plain literals (a variable, expression, or FORM
   * string). Used to tell whether the argument a callee dispatches on is
   * enumerable at this call site — an unrelated variable in another position
   * does not defeat dispatch analysis of the dispatched one.
   */
  nonLiteralArgs: NonLiteralArg[];
}

export interface NonLiteralArg {
  /** Positional index of the argument. */
  index: number;
  /**
   * Static leading text of a FORM-string argument (`@"初期%x%"` → `初期`), so a
   * dynamic key can only match CASE keys with this prefix. `null` for a bare
   * variable/expression, whose value is unknown (any key could match).
   */
  prefix: string | null;
}

export interface GotoRef {
  name: string;
  nameRange: Range;
  via: string;
  tolerant: boolean;
}

export interface VarRef {
  name: string;
  nameRange: Range;
  /** Subscript expressions (bare identifiers may be CSV names). */
  subs: Expr[];
}

export interface FuncSym {
  name: string;
  nameRange: Range;
  decl: FuncDeclLine;
  attrs: FuncAttrs;
  /** Leading `;` comment block directly above the `@decl`, if any (doc text). */
  doc?: string;
  locals: Map<string, LocalVar>;
  labels: Map<string, LabelLine[]>;
  /** Lines belonging to this function body, in order (excludes decl/attrs). */
  body: LineNode[];
  calls: CallRef[];
  gotos: GotoRef[];
  varRefs: VarRef[];
  /**
   * Static prefixes of dynamic CALL/JUMP-FORM targets, e.g. `COM_ABLE` from
   * `TRYCALLFORM COM_ABLE{LCOUNT}`. Any `@COM_ABLE*` function is reachable
   * through such a site, so these mark whole families as possibly-called.
   */
  dynamicCallPrefixes: string[];
  /** Physical line range [startLine, endLine] inclusive. */
  startLine: number;
  endLine: number;
}

/** ERH #DEFINE macro definition. */
export interface DefineSym {
  name: string;
  nameRange: Range;
  line: number;
}

export interface ParsedFile {
  /** All classified logical lines in order. */
  lines: LineNode[];
  functions: FuncSym[];
  /** ERH-level #DIM/#DIMS globals and #DEFINE macros. */
  globals: LocalVar[];
  defines: DefineSym[];
  diagnostics: Diagnostic[];
}
