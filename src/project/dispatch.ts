import type { FuncSym, StmtLine } from "../core/ast.js";
import type { Range } from "../core/diagnostics.js";
import { normalizeName } from "../core/text.js";

export interface DispatchEntry {
  key: string;
  keyRange: Range;
}

/**
 * String keys of every `SELECTCASE` that dispatches on one of the function's
 * arguments — `ARG`/`ARGS` (with any subscript) or a declared parameter. Each
 * `CASE "literal"` value yields an entry pointing at that literal, so a caller
 * passing the string can jump to the branch that handles it.
 */
export function extractCaseDispatch(fn: FuncSym): DispatchEntry[] {
  const argNames = new Set(["ARG", "ARGS"]);
  for (const p of fn.decl.params) argNames.add(normalizeName(p.target.name));

  const entries: DispatchEntry[] = [];
  const selectStack: boolean[] = []; // per open SELECTCASE: dispatches on an arg?

  for (const node of fn.body) {
    if (node.kind !== "stmt") continue;
    const name = normalizeName(node.command.name);
    if (name === "SELECTCASE") {
      selectStack.push(dispatchesOnArg(node, argNames));
    } else if (name === "ENDSELECT") {
      selectStack.pop();
    } else if (name === "CASE" && selectStack[selectStack.length - 1] && node.args.kind === "case") {
      for (const cond of node.args.conds) {
        if (cond.kind === "value" && cond.expr.kind === "str") {
          entries.push({ key: cond.expr.value, keyRange: cond.expr.range });
        }
      }
    }
  }
  return entries;
}

function dispatchesOnArg(selectcase: StmtLine, argNames: ReadonlySet<string>): boolean {
  if (selectcase.args.kind !== "exprs") return false;
  const e = selectcase.args.exprs[0];
  return e?.kind === "var" && argNames.has(normalizeName(e.name));
}
