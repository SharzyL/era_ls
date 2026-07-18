import type { FuncParam, FuncSym, StmtLine } from "../core/ast.js";
import type { Range } from "../core/diagnostics.js";
import { normalizeName } from "../core/text.js";

export interface DispatchEntry {
  key: string;
  keyRange: Range;
  /** Positional argument the SELECTCASE dispatches on (the caller's arg slot). */
  argIndex: number;
}

/**
 * String keys of every `SELECTCASE` that dispatches on one of the function's
 * arguments — `ARG`/`ARGS` (with any subscript) or a declared parameter. Each
 * `CASE "literal"` value yields an entry pointing at that literal, so a caller
 * passing the string can jump to the branch that handles it. `argIndex` is the
 * positional argument dispatched on, so a caller's *other* arguments don't
 * affect whether that call's dispatch value is enumerable.
 */
export function extractCaseDispatch(fn: FuncSym): DispatchEntry[] {
  const entries: DispatchEntry[] = [];
  const selectStack: number[] = []; // per open SELECTCASE: dispatched arg index, or -1

  for (const node of fn.body) {
    if (node.kind !== "stmt") continue;
    const name = normalizeName(node.command.name);
    if (name === "SELECTCASE") {
      selectStack.push(dispatchArgIndexOf(node, fn.decl.params));
    } else if (name === "ENDSELECT") {
      selectStack.pop();
    } else if (name === "CASE" && node.args.kind === "case") {
      const argIndex = selectStack[selectStack.length - 1] ?? -1;
      if (argIndex < 0) continue;
      for (const cond of node.args.conds) {
        if (cond.kind === "value" && cond.expr.kind === "str") {
          entries.push({ key: cond.expr.value, keyRange: cond.expr.range, argIndex });
        }
      }
    }
  }
  return entries;
}

/** The positional argument a SELECTCASE dispatches on, or -1 if it's not an arg. */
function dispatchArgIndexOf(selectcase: StmtLine, params: FuncParam[]): number {
  if (selectcase.args.kind !== "exprs") return -1;
  const e = selectcase.args.exprs[0];
  if (e?.kind !== "var") return -1;
  const base = normalizeName(e.name);
  const pIdx = params.findIndex((p) => normalizeName(p.target.name) === base);
  if (pIdx >= 0) return pIdx;
  // Bare ARG/ARGS (not a named parameter): ARGS:n → the n-th argument, else 0.
  if (base === "ARG" || base === "ARGS") {
    const sub = e.subs[0];
    return sub?.kind === "num" ? Number(sub.value) : 0;
  }
  return -1;
}
