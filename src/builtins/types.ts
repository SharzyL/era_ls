/**
 * Schema for builtin tables extracted from the Emuera C# source
 * (~/ws/dev/contrib/emuera, Emuera 1824+v18 lineage).
 */

/**
 * Simplified argument classification for statement parsing, mapped from
 * Emuera's FunctionArgType (Runtime/Script/Statements/FunctionArgType.cs):
 *
 * - VOID                         -> "void"
 * - INT_EXPRESSION(_NULLABLE)    -> "intExpr"
 * - STR_EXPRESSION(_NULLABLE)    -> "strExpr"
 * - EXPRESSION(_NULLABLE)        -> "expr"
 * - STR / STR_NULLABLE           -> "raw"
 * - KEYWORD                      -> "keyword"
 * - FORM_STR(_NULLABLE)          -> "form"
 * - SP_PRINTV / INT_ANY          -> "exprList"
 * - FORM_STR_ANY                 -> "formList"
 * - SP_CALL / SP_CALLF           -> "call"
 * - SP_CALLFORM / SP_CALLFORMF   -> "callform"
 * - CASE                         -> "case"
 * - SP_FOR_NEXT                  -> "forNext"
 * - VAR_INT / VAR_STR / SP_VAR / SP_GETINT -> "var"
 * - METHOD                       -> "method"
 * - all other SP_*               -> "special" (original name kept in `sp`)
 */
export type ArgKind =
  | "void"
  | "intExpr"
  | "strExpr"
  | "expr"
  | "raw"
  | "keyword"
  | "form"
  | "exprList"
  | "formList"
  | "call"
  | "callform"
  | "var"
  | "forNext"
  | "case"
  | "method"
  | "special";

export interface CommandDef {
  readonly name: string;
  readonly arg: ArgKind;
  /** True when Emuera allows the argument to be omitted entirely. */
  readonly argOptional?: boolean;
  /** Original Emuera FunctionArgType name, kept for all SP_* kinds. */
  readonly sp?: string;
  /**
   * Raw flag names from FunctionIdentifier.cs (e.g. "EXTENDED",
   * "METHOD_SAFE", "IS_PRINT", "FORCE_SETARG", "PARTIAL_FLOW", ...).
   * Kept verbatim so semantics can be derived without re-reading C#.
   */
  readonly flags?: readonly string[];
  readonly doc?: string;
}

/** Expression-context builtin function (Emuera FunctionMethod). */
export interface MethodDef {
  readonly name: string;
  readonly returns: "int" | "str" | "unknown";
  readonly minArgs?: number;
  readonly maxArgs?: number; // -1 (as Infinity) encoded as undefined + variadic
  readonly variadic?: boolean;
  readonly doc?: string;
}

/** Builtin variable (Emuera VariableCode). */
export interface VariableDef {
  readonly name: string;
  readonly type: "int" | "str";
  /** Character-scoped variable (CFLAG, TALENT, ...). */
  readonly chara?: boolean;
  /** Array dimensionality: 0 scalar, 1..3 arrays. */
  readonly dims?: 0 | 1 | 2 | 3;
  /** CSV basename (without .csv) whose rows name this variable's indices. */
  readonly csv?: string;
  /** Raw flag names from VariableCode.cs kept verbatim. */
  readonly flags?: readonly string[];
  readonly doc?: string;
}
