import type { FuncSym, ParsedFile } from "../../core/ast.js";
import type { Position, Range } from "../../core/diagnostics.js";
import { normalizeName, rangeContains } from "../../core/text.js";
import type { ProjectIndex } from "../../project/index.js";
import { extractCaseDispatch } from "../../project/dispatch.js";
import type { DefContext, DefLocation } from "./definition.js";

export type SymbolKind = "function" | "label" | "local" | "csvConstant";

export interface Occurrences {
  name: string;
  kind: SymbolKind;
  /** Declaration site(s). */
  declarations: DefLocation[];
  /** Use sites (excludes declarations). */
  references: DefLocation[];
  /** The specific occurrence range under the cursor. */
  hitRange: Range;
}

/**
 * Classify the symbol under `pos` and gather all of its occurrences. Only
 * symbols whose occurrences can be found completely are handled — user
 * functions (project-wide call sites), `$labels` and local variables
 * (function-scoped). Builtins, CSV names, `#DEFINE`s and unknown identifiers
 * return null (not safely renameable / no meaningful reference set here).
 */
export function findOccurrences(
  parsed: ParsedFile,
  index: ProjectIndex,
  pos: Position,
  ctx: DefContext,
): Occurrences | null {
  for (const fn of parsed.functions) {
    if (rangeContains(fn.nameRange, pos)) return funcOcc(index, fn.name, fn.nameRange);
    for (const call of fn.calls) {
      if (!call.dynamic && rangeContains(call.nameRange, pos)) return funcOcc(index, call.name, call.nameRange);
    }
    for (const labels of fn.labels.values()) {
      for (const l of labels) {
        if (rangeContains(l.nameRange, pos)) return labelOcc(fn, l.name, l.nameRange, ctx);
      }
    }
    for (const g of fn.gotos) {
      if (rangeContains(g.nameRange, pos)) return labelOcc(fn, g.name, g.nameRange, ctx);
    }
    for (const local of fn.locals.values()) {
      if (rangeContains(local.nameRange, pos)) return localOcc(fn, local.name, local.nameRange, ctx);
    }
    for (const p of fn.decl.params) {
      if (rangeContains(p.target.nameRange, pos) && fn.locals.has(normalizeName(p.target.name))) {
        return localOcc(fn, p.target.name, p.target.nameRange, ctx);
      }
    }
    // A variable use under the cursor: a head or a subscript.
    for (const ref of fn.varRefs) {
      if (rangeContains(ref.nameRange, pos)) {
        // Head: renameable only if it is a function-local variable.
        return fn.locals.has(normalizeName(ref.name)) ? localOcc(fn, ref.name, ref.nameRange, ctx) : null;
      }
      for (const sub of ref.subs) {
        if (sub.kind !== "var" || sub.subs.length !== 0 || !rangeContains(sub.nameRange, pos)) continue;
        // A subscript is a local index variable, or a CSV constant of the
        // parent variable's family.
        if (fn.locals.has(normalizeName(sub.name))) return localOcc(fn, sub.name, sub.nameRange, ctx);
        const family = index.variableCsv(ref.name);
        if (family && index.csvNameDef(family, sub.name)) return csvOcc(index, family, sub.name, sub.nameRange);
        return null;
      }
    }
  }
  return null;
}

/** `includeDeclaration` adds the definition site(s) to the reference list. */
export function findReferences(
  parsed: ParsedFile,
  index: ProjectIndex,
  pos: Position,
  ctx: DefContext,
  includeDeclaration: boolean,
): DefLocation[] {
  const occ = findOccurrences(parsed, index, pos, ctx);
  if (occ) return includeDeclaration ? [...occ.references, ...occ.declarations] : occ.references;

  // On a SELECTCASE dispatch key: find every caller passing that string.
  const hit = dispatchCaseUnderCursor(parsed, pos);
  if (hit) {
    const callers = index.dispatchCallerSites(hit.func, hit.key).map((s) => ({ file: s.file, range: s.range }));
    return includeDeclaration ? [...callers, { file: ctx.path, range: hit.range }] : callers;
  }
  return [];
}

/** The dispatch CASE key under the cursor, and the function that owns it. */
function dispatchCaseUnderCursor(
  parsed: ParsedFile,
  pos: Position,
): { func: string; key: string; range: Range } | null {
  for (const fn of parsed.functions) {
    for (const entry of extractCaseDispatch(fn)) {
      if (rangeContains(entry.keyRange, pos)) return { func: fn.name, key: entry.key, range: entry.keyRange };
    }
  }
  return null;
}

function funcOcc(index: ProjectIndex, name: string, hitRange: Range): Occurrences {
  return {
    name,
    kind: "function",
    declarations: index.functionDefs(name).map((d) => ({ file: d.file, range: d.nameRange })),
    references: index.referencesTo(name).map((s) => ({ file: s.file, range: s.range })),
    hitRange,
  };
}

function labelOcc(fn: FuncSym, label: string, hitRange: Range, ctx: DefContext): Occurrences {
  const key = normalizeName(label);
  return {
    name: label,
    kind: "label",
    declarations: (fn.labels.get(key) ?? []).map((l) => ({ file: ctx.path, range: l.nameRange })),
    references: fn.gotos
      .filter((g) => normalizeName(g.name) === key)
      .map((g) => ({ file: ctx.path, range: g.nameRange })),
    hitRange,
  };
}

function localOcc(fn: FuncSym, name: string, hitRange: Range, ctx: DefContext): Occurrences {
  const key = normalizeName(name);
  const decl = fn.locals.get(key);
  const references: DefLocation[] = [];
  for (const p of fn.decl.params) {
    if (normalizeName(p.target.name) === key) references.push({ file: ctx.path, range: p.target.nameRange });
  }
  for (const ref of fn.varRefs) {
    if (normalizeName(ref.name) === key) references.push({ file: ctx.path, range: ref.nameRange });
    for (const sub of ref.subs) {
      if (sub.kind === "var" && sub.subs.length === 0 && normalizeName(sub.name) === key) {
        references.push({ file: ctx.path, range: sub.nameRange });
      }
    }
  }
  return {
    name: decl?.name ?? name,
    kind: "local",
    declarations: decl ? [{ file: ctx.path, range: decl.nameRange }] : [],
    references,
    hitRange,
  };
}

function csvOcc(index: ProjectIndex, family: string, name: string, hitRange: Range): Occurrences {
  const def = index.csvNameDef(family, name);
  return {
    name,
    kind: "csvConstant",
    declarations: def ? [{ file: def.file, range: def.range }] : [],
    references: index.csvConstantUses(family, name).map((u) => ({ file: u.file, range: u.range })),
    hitRange,
  };
}
