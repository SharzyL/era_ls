import type { FuncSym, ParsedFile } from "../core/ast.js";
import { type Diagnostic, type DiagName, makeDiag, type Range, type Severity } from "../core/diagnostics.js";
import { normalizeName } from "../core/text.js";
import type { ProjectIndex } from "./index.js";

export interface AnalyzeContext {
  /** Path/URI of the file being analyzed (identity within the index). */
  path: string;
}

/**
 * Bare identifiers that are Emuera keyword operands, not variables — e.g. the
 * FORWARD/BACK sort direction of SORTCHARA/SORTARRAY (ArgumentBuilder.cs:466).
 * These reach us as variable references because such commands are parsed
 * leniently, so they must be excluded from unknown-identifier reporting.
 */
const BARE_KEYWORDS = new Set(["FORWARD", "BACK"]);

/**
 * Cross-file (project-level) diagnostics for one parsed file, resolved
 * against the workspace index. All checks are conservative: when a symbol
 * cannot be confidently proven unknown, nothing is reported. Severities for
 * TRY-family (tolerant) sites are downgraded to hints.
 */
export function analyzeFile(parsed: ParsedFile, index: ProjectIndex, ctx: AnalyzeContext): Diagnostic[] {
  const out: Diagnostic[] = [];
  const push = (name: DiagName, range: Range, message: string, severity?: Severity) => {
    const d = makeDiag(name, range, message);
    out.push(severity ? { ...d, severity } : d);
  };

  for (const fn of parsed.functions) {
    checkCalls(fn, index, push);
    checkGotos(fn, push);
    checkCsvNames(fn, index, push);
    checkUnknownIdentifiers(fn, index, push);
    checkDuplicate(fn, index, ctx, push);
  }
  return out;
}

type Push = (name: DiagName, range: Range, message: string, severity?: Severity) => void;

function checkCalls(fn: FuncSym, index: ProjectIndex, push: Push): void {
  for (const call of fn.calls) {
    if (call.dynamic) continue;
    const known =
      index.hasFunction(call.name) || index.isEventName(call.name) || index.isSystemName(call.name);
    if (call.via === "expr") {
      // Expression funcall: a builtin method or a user function. Missing
      // builtins are possible, so unknown ones are only a hint.
      if (known || index.isBuiltinMethod(call.name) || index.isBuiltinCommand(call.name)) continue;
      push("unknownFunction", call.nameRange, `function @${call.name} is not defined`, "hint");
      continue;
    }
    if (known) continue;
    push(
      "unknownFunction",
      call.nameRange,
      `${call.via} target @${call.name} is not defined`,
      call.tolerant ? "hint" : "error",
    );
  }
}

function checkGotos(fn: FuncSym, push: Push): void {
  for (const g of fn.gotos) {
    if (fn.labels.has(normalizeName(g.name))) continue;
    push(
      "unknownGotoLabel",
      g.nameRange,
      `label $${g.name} is not defined in @${fn.name}`,
      g.tolerant ? "hint" : "error",
    );
  }
}

function checkCsvNames(fn: FuncSym, index: ProjectIndex, push: Push): void {
  for (const ref of fn.varRefs) {
    const family = index.variableCsv(ref.name);
    if (!family) continue;
    const names = index.csvNames(family);
    if (!names) continue; // no CSV file loaded for this family → don't guess
    for (const sub of ref.subs) {
      if (sub.kind !== "var" || sub.subs.length !== 0) continue; // only bare identifiers
      const key = normalizeName(sub.name);
      if (resolvableIndex(key, fn, index)) continue; // a variable used as an index
      // Emuera resolves VAR:name as variable -> function ref -> CSV constant
      // (ExpressionParser.cs:260); a matching function name is accepted.
      if (index.hasFunction(key) || index.isEventName(key) || index.isSystemName(key)) continue;
      if (BARE_KEYWORDS.has(key)) continue;
      if (names.has(key)) continue; // a valid CSV constant name
      push("unknownCsvName", sub.nameRange, `'${sub.name}' is not a name defined in ${family}.csv`);
    }
  }
}

function checkUnknownIdentifiers(fn: FuncSym, index: ProjectIndex, push: Push): void {
  for (const ref of fn.varRefs) {
    const key = normalizeName(ref.name);
    if (resolvableIndex(key, fn, index)) continue;
    // A name that is actually a function/event referenced bare is unusual but
    // legal in some contexts; don't flag it.
    if (index.hasFunction(key) || index.isEventName(key) || index.isSystemName(key)) continue;
    if (BARE_KEYWORDS.has(key)) continue;
    push("unknownIdentifier", ref.nameRange, `'${ref.name}' is not a known variable, constant, or macro`);
  }
}

function checkDuplicate(fn: FuncSym, index: ProjectIndex, ctx: AnalyzeContext, push: Push): void {
  const key = normalizeName(fn.name);
  if (index.isEventName(key) || index.isSystemName(key)) return; // legal multi-definition
  const defs = index.functionDefs(key);
  if (defs.length < 2) return;
  const thisLine = fn.nameRange.start.line;
  const hasEarlier = defs.some(
    (d) => d.file < ctx.path || (d.file === ctx.path && d.nameRange.start.line < thisLine),
  );
  if (hasEarlier) {
    push("duplicateFunction", fn.nameRange, `function @${fn.name} is already defined elsewhere`);
  }
}

/** A subscript/identifier that resolves to a variable, global, or constant. */
function resolvableIndex(key: string, fn: FuncSym, index: ProjectIndex): boolean {
  return index.isBuiltinVariable(key) || fn.locals.has(key) || index.hasGlobal(key) || index.hasDefine(key);
}
