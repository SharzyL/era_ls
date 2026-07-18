import type { ParsedFile } from "../../core/ast.js";
import type { Position, Range } from "../../core/diagnostics.js";
import { isIdentChar } from "../../core/lexer.js";
import { rangeContains } from "../../core/text.js";
import { extractCaseDispatch } from "../../project/dispatch.js";
import type { CallSite, ProjectIndex } from "../../project/index.js";
import type { DefContext } from "./definition.js";
import { findOccurrences } from "./references.js";

export interface RenameEdit {
  file: string;
  range: Range;
  newText: string;
}

/** Why a rename can't proceed at the cursor — for a client-facing message. */
export type RenameBlock =
  | { kind: "builtin" }
  | { kind: "define" }
  | { kind: "dispatch-safe"; func: string; key: string }
  | { kind: "dispatch-unsafe"; func: string; key: string; examples: CallSite[]; total: number; dynamic: boolean };

/** True if `name` is a legal ERB identifier (no terminator characters). */
function isValidName(name: string): boolean {
  return name.length > 0 && [...name].every(isIdentChar);
}

/**
 * The range of the renameable symbol under `pos`. When the cursor is on
 * something we can't rename completely, returns a {@link RenameBlock} so the
 * server can explain why; returns null when there is nothing there at all.
 */
export function prepareRename(
  parsed: ParsedFile,
  index: ProjectIndex,
  pos: Position,
  ctx: DefContext,
): Range | RenameBlock | null {
  const occ = findOccurrences(parsed, index, pos, ctx);
  if (occ) return occ.hitRange;
  return renameBlock(parsed, index, pos);
}

/** Classify why the cursor position can't be renamed, if we can explain it. */
export function renameBlock(parsed: ParsedFile, index: ProjectIndex, pos: Position): RenameBlock | null {
  const disp = dispatchKeyUnderCursor(parsed, index, pos);
  if (disp) {
    const examples = index.opaqueCallSites(disp.func, disp.key);
    const dynamic = index.isDynamicallyReachable(disp.func);
    if (examples.length > 0 || dynamic) {
      return { kind: "dispatch-unsafe", func: disp.func, key: disp.key, examples, total: examples.length, dynamic };
    }
    return { kind: "dispatch-safe", func: disp.func, key: disp.key };
  }
  for (const fn of parsed.functions) {
    for (const call of fn.calls) {
      if (!call.dynamic && rangeContains(call.nameRange, pos)) {
        return index.isBuiltinCommand(call.name) || index.isBuiltinMethod(call.name) ? { kind: "builtin" } : null;
      }
    }
    for (const ref of fn.varRefs) {
      if (rangeContains(ref.nameRange, pos)) {
        if (index.isBuiltinVariable(ref.name)) return { kind: "builtin" };
        if (index.defineDef(ref.name)) return { kind: "define" };
        return null;
      }
    }
    for (const node of fn.body) {
      if (node.kind === "stmt" && rangeContains(node.nameRange, pos)) return { kind: "builtin" };
    }
  }
  return null;
}

/** A SELECTCASE dispatch key under the cursor — a CASE branch or a caller's key. */
function dispatchKeyUnderCursor(
  parsed: ParsedFile,
  index: ProjectIndex,
  pos: Position,
): { func: string; key: string } | null {
  for (const fn of parsed.functions) {
    for (const call of fn.calls) {
      if (call.dynamic) continue;
      for (const s of call.stringArgs) {
        if (rangeContains(s.range, pos) && index.caseTargets(call.name, s.value).length > 0) {
          return { func: call.name, key: s.value };
        }
      }
    }
    for (const e of extractCaseDispatch(fn)) {
      if (rangeContains(e.keyRange, pos)) return { func: fn.name, key: e.key };
    }
  }
  return null;
}

/**
 * Edits to rename the symbol under `pos` to `newName`. Returns null if the
 * cursor is not on a renameable symbol or the new name is not a valid ERB
 * identifier. Functions rename project-wide (declaration + every static call
 * site); `$labels` and locals rename within their function.
 *
 * Note: dynamically-constructed calls (`CALLFORM …{expr}…`) cannot be found
 * statically, so renaming a function will not touch them.
 */
export function computeRename(
  parsed: ParsedFile,
  index: ProjectIndex,
  pos: Position,
  ctx: DefContext,
  newName: string,
): RenameEdit[] | null {
  if (!isValidName(newName)) return null;
  const occ = findOccurrences(parsed, index, pos, ctx);
  if (!occ) return null;

  const edits: RenameEdit[] = [];
  const seen = new Set<string>();
  for (const loc of [...occ.declarations, ...occ.references]) {
    const key = `${loc.file}:${loc.range.start.line}:${loc.range.start.character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    edits.push({ file: loc.file, range: loc.range, newText: newName });
  }
  return edits;
}
