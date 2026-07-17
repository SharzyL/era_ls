import type { FuncSym, ParsedFile } from "../../core/ast.js";
import type { Position, Range } from "../../core/diagnostics.js";
import { rangeContains } from "../../core/text.js";
import type { ProjectIndex } from "../../project/index.js";

export interface DefContext {
  /** Path/URI identity of the file the cursor is in. */
  path: string;
}

export interface DefLocation {
  file: string;
  range: Range;
}

/**
 * Resolve the definition(s) of the symbol under `pos`:
 * - CALL/JUMP/CALLF target or expression funcall -> user function definition(s)
 * - GOTO target -> $label in the same function
 * - a variable reference -> its function-local #DIM/VARI declaration, else an
 *   ERH #DIM global, else a #DEFINE macro
 * - a CSV subscript name (e.g. CFLAG:優先順位) -> the row in the CSV file
 */
export function findDefinition(
  parsed: ParsedFile,
  index: ProjectIndex,
  pos: Position,
  ctx: DefContext,
): DefLocation[] {
  for (const fn of parsed.functions) {
    for (const call of fn.calls) {
      if (call.dynamic) continue;
      if (rangeContains(call.nameRange, pos)) {
        return index.functionDefs(call.name).map((d) => ({ file: d.file, range: d.nameRange }));
      }
      // On a string-literal argument: jump to the callee's `CASE "arg"` branch
      // if that function dispatches on the argument with a SELECTCASE.
      for (const s of call.stringArgs) {
        if (rangeContains(s.range, pos)) {
          return index.caseTargets(call.name, s.value).map((t) => ({ file: t.file, range: t.range }));
        }
      }
    }
    for (const g of fn.gotos) {
      if (rangeContains(g.nameRange, pos)) {
        const labels = fn.labels.get(g.name.toUpperCase()) ?? [];
        return labels.map((l) => ({ file: ctx.path, range: l.nameRange }));
      }
    }
    for (const ref of fn.varRefs) {
      if (rangeContains(ref.nameRange, pos)) {
        return resolveVarName(ref.name, fn, index, ctx);
      }
      for (const sub of ref.subs) {
        if (sub.kind !== "var" || sub.subs.length !== 0) continue;
        if (!rangeContains(sub.nameRange, pos)) continue;
        // Emuera resolves a subscript as a variable first (e.g. a loop var
        // used as an index), then as a CSV constant of the parent's family.
        const asVar = resolveVarName(sub.name, fn, index, ctx);
        if (asVar.length > 0) return asVar;
        const family = index.variableCsv(ref.name);
        const csv = family ? index.csvNameDef(family, sub.name) : undefined;
        return csv ? [{ file: csv.file, range: csv.range }] : [];
      }
    }
  }
  return [];
}

/** A variable name -> its function-local #DIM, else ERH global, else #DEFINE. */
function resolveVarName(name: string, fn: FuncSym, index: ProjectIndex, ctx: DefContext): DefLocation[] {
  const local = fn.locals.get(name.toUpperCase());
  if (local) return [{ file: ctx.path, range: local.nameRange }];
  const global = index.globalDef(name);
  if (global) return [{ file: global.file, range: global.nameRange }];
  const def = index.defineDef(name);
  if (def) return [{ file: def.file, range: def.nameRange }];
  return [];
}
