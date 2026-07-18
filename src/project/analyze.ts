import type { FuncSym, ParsedFile } from "../core/ast.js";
import { type Diagnostic, type DiagName, makeDiag, type Range, type Severity } from "../core/diagnostics.js";
import { normalizeName } from "../core/text.js";
import { extractCaseDispatch } from "./dispatch.js";
import type { ProjectIndex } from "./index.js";

export interface AnalyzeContext {
  /** Path/URI of the file being analyzed (identity within the index). */
  path: string;
}

export interface AnalyzeOptions {
  /**
   * Opt-in "unused" lints (off by default): functions with no static caller
   * and dispatch CASE keys no caller reaches. Both require a fully-indexed
   * project and are suppressed wherever dynamic dispatch defeats the analysis.
   */
  unused?: boolean;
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
export function analyzeFile(
  parsed: ParsedFile,
  index: ProjectIndex,
  ctx: AnalyzeContext,
  opts: AnalyzeOptions = {},
): Diagnostic[] {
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
    if (opts.unused) {
      checkUnusedFunction(fn, index, push);
      checkUnusedDispatchCases(fn, index, push);
    }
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

/**
 * A user function no caller reaches. Conservative: engine entry points (event
 * / system functions) are excluded, as are functions reachable through a
 * dynamic `*FORM PREFIX{…}` target. Emitted as a hint — even so, engine
 * naming conventions can produce false positives, so it is opt-in.
 */
function checkUnusedFunction(fn: FuncSym, index: ProjectIndex, push: Push): void {
  const name = fn.name;
  if (index.isEventName(name) || index.isSystemName(name)) return;
  if (index.referencesTo(name).length > 0) return;
  if (index.isDynamicallyReachable(name)) return;
  push("unusedFunction", fn.nameRange, `function @${name} is never called`, "hint");
}

/**
 * A `CASE "key"` of an argument-dispatching SELECTCASE that no caller ever
 * selects. A key is flagged only when it is fully accounted for: the function
 * has callers, no literal caller passes it, no caller could reach it through a
 * non-literal dispatched argument (a bare variable, or a FORM string whose
 * static prefix matches the key), and the function is not dynamically reachable.
 */
function checkUnusedDispatchCases(fn: FuncSym, index: ProjectIndex, push: Push): void {
  const cases = extractCaseDispatch(fn);
  if (cases.length === 0) return;
  if (index.referencesTo(fn.name).length === 0) return; // no callers: a function-level concern
  if (index.isDynamicallyReachable(fn.name)) return; // any key could be produced by name
  for (const c of cases) {
    if (index.dispatchCallerSites(fn.name, c.key).length > 0) continue; // a literal caller reaches it
    if (index.hasOpaqueCaller(fn.name, c.key)) continue; // a variable/prefix-matching caller might
    push("unusedDispatchCase", c.keyRange, `CASE "${c.key}" in @${fn.name} is never dispatched by any caller`, "hint");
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
