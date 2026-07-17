export type Severity = "error" | "warning" | "info" | "hint";

/** Positions use LSP conventions: 0-based line, UTF-16 code-unit character. */
export interface Position {
  line: number;
  character: number;
}

export interface Range {
  start: Position;
  end: Position;
}

export interface Diagnostic {
  code: DiagCode;
  message: string;
  range: Range;
  severity: Severity;
}

/**
 * ERA1xx: single-file syntax / structure.
 * ERA2xx: cross-file / project-level (index required).
 */
export const DIAG = {
  // --- lines / lexing ---
  uninterpretableLine: ["ERA100", "error"],
  invalidFuncDecl: ["ERA101", "error"],
  sharpOutsidePlace: ["ERA102", "warning"],
  unknownSharpAttr: ["ERA103", "warning"],
  invalidSharpLine: ["ERA104", "error"],
  duplicateLocalVar: ["ERA105", "error"],
  attrConflict: ["ERA106", "warning"],
  stmtBeforeFunc: ["ERA107", "warning"],
  invalidPreprocessor: ["ERA108", "warning"],
  unmatchedPreprocessor: ["ERA109", "warning"],
  labelWithArgs: ["ERA110", "warning"],
  duplicateLabel: ["ERA111", "error"],
  expressionSyntax: ["ERA112", "error"],
  unterminatedString: ["ERA113", "error"],
  unterminatedInterpolation: ["ERA114", "error"],
  noSpaceAfterCommand: ["ERA115", "error"],
  invalidAssignment: ["ERA116", "error"],
  lineConcatenation: ["ERA117", "error"],
  junkAfterPreprocessor: ["ERA118", "warning"],
  argumentSyntax: ["ERA119", "error"],
  // --- blocks ---
  closerWithoutOpener: ["ERA120", "error"],
  openerWithoutCloser: ["ERA121", "error"],
  mismatchedCloser: ["ERA122", "error"],
  stmtOutsideBranch: ["ERA123", "error"],
  badSifTarget: ["ERA124", "error"],
  breakOutsideLoop: ["ERA125", "error"],
  stmtNotAllowedInData: ["ERA126", "error"],
  labelInDataBlock: ["ERA127", "error"],
  nestedDataBlock: ["ERA128", "error"],
  branchAfterElse: ["ERA129", "warning"],
  nestedRepeat: ["ERA130", "warning"],
  sifEmptyNextLine: ["ERA131", "info"],
  erhUnexpectedLine: ["ERA132", "warning"],
  eventFuncWithParams: ["ERA133", "error"],
  // --- cross-file (M2) ---
  unknownFunction: ["ERA200", "error"],
  duplicateFunction: ["ERA201", "warning"],
  unknownCsvName: ["ERA202", "error"],
  unknownGotoLabel: ["ERA203", "error"],
  unknownIdentifier: ["ERA204", "warning"],
  unusedFunction: ["ERA205", "hint"],
  unusedDispatchCase: ["ERA206", "hint"],
} as const satisfies Record<string, readonly [string, Severity]>;

export type DiagName = keyof typeof DIAG;
export type DiagCode = (typeof DIAG)[DiagName][0];

export function makeDiag(name: DiagName, range: Range, message: string): Diagnostic {
  const [code, severity] = DIAG[name];
  return { code, message, range, severity };
}

/** Sink passed through the parser; collects diagnostics for one file. */
export class DiagnosticSink {
  readonly items: Diagnostic[] = [];

  add(name: DiagName, range: Range, message: string): void {
    this.items.push(makeDiag(name, range, message));
  }

  get hasError(): boolean {
    return this.items.some((d) => d.severity === "error");
  }
}
