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
  | { kind: "dispatch-unsafe"; func: string; key: string; examples: CallSite[]; total: number; dynamic: boolean };

/** Prepare result: a plain range, a range + placeholder, or a block reason. */
export type PrepareResult = Range | { range: Range; placeholder: string } | RenameBlock;

/** True if `name` is a legal ERB identifier (no terminator characters). */
function isValidName(name: string): boolean {
  return name.length > 0 && [...name].every(isIdentChar);
}

/** A dispatch key may be any string; only quotes / newlines break the literal. */
function isValidKey(name: string): boolean {
  return name.length > 0 && !name.includes('"') && !/[\r\n]/.test(name);
}

/** The span inside a `"..."` literal, excluding the surrounding quotes. */
function innerRange(r: Range): Range {
  return {
    start: { line: r.start.line, character: r.start.character + 1 },
    end: { line: r.end.line, character: r.end.character - 1 },
  };
}

/**
 * The range of the renameable symbol under `pos`. A SELECTCASE dispatch key is
 * always offered for rename (range + placeholder); if it is unsafe the rename
 * request confirms before applying. When the cursor is on something we can't
 * rename, returns a {@link RenameBlock} to explain why; null if nothing is there.
 */
export function prepareRename(
  parsed: ParsedFile,
  index: ProjectIndex,
  pos: Position,
  ctx: DefContext,
): PrepareResult | null {
  const occ = findOccurrences(parsed, index, pos, ctx);
  if (occ) return occ.hitRange;
  const disp = dispatchKeyUnderCursor(parsed, index, pos);
  if (disp) return { range: innerRange(disp.range), placeholder: disp.key };
  return renameBlock(parsed, index, pos);
}

/** The block reason for an unsafe dispatch key, or null if it is safe to rename. */
function dispatchUnsafe(index: ProjectIndex, disp: { func: string; key: string }): RenameBlock | null {
  const examples = index.opaqueCallSites(disp.func, disp.key);
  const dynamic = index.isDynamicallyReachable(disp.func);
  if (examples.length > 0 || dynamic) {
    return { kind: "dispatch-unsafe", func: disp.func, key: disp.key, examples, total: examples.length, dynamic };
  }
  return null;
}

/**
 * If the cursor is on an *unsafe* dispatch key, the block describing why —
 * used to confirm a forced rename. Null for a safe key or a non-dispatch site.
 */
export function dispatchRenameBlock(parsed: ParsedFile, index: ProjectIndex, pos: Position): RenameBlock | null {
  const disp = dispatchKeyUnderCursor(parsed, index, pos);
  return disp ? dispatchUnsafe(index, disp) : null;
}

/** Classify why a non-dispatch cursor position can't be renamed, if explainable. */
export function renameBlock(parsed: ParsedFile, index: ProjectIndex, pos: Position): RenameBlock | null {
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
): { func: string; key: string; range: Range } | null {
  for (const fn of parsed.functions) {
    for (const call of fn.calls) {
      if (call.dynamic) continue;
      for (const s of call.stringArgs) {
        if (rangeContains(s.range, pos) && index.caseTargets(call.name, s.value).length > 0) {
          return { func: call.name, key: s.value, range: s.range };
        }
      }
    }
    for (const e of extractCaseDispatch(fn)) {
      if (rangeContains(e.keyRange, pos)) return { func: fn.name, key: e.key, range: e.keyRange };
    }
  }
  return null;
}

/**
 * Edits to rename the symbol under `pos` to `newName`. Returns null if the
 * cursor is not on a renameable symbol or the new name is invalid. Functions
 * rename project-wide (declaration + every static call site); `$labels` and
 * locals rename within their function; a safe SELECTCASE dispatch key renames
 * its `CASE` branch(es) plus every literal caller passing it.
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
  const occ = findOccurrences(parsed, index, pos, ctx);
  if (occ) {
    if (!isValidName(newName)) return null;
    return dedupe(
      [...occ.declarations, ...occ.references].map((loc) => ({ file: loc.file, range: loc.range, newText: newName })),
    );
  }
  // A dispatch key: rewrite the inner text of each CASE and literal caller.
  // Edits cover only the statically findable sites; when the key is unsafe the
  // server confirms first (a forced rename leaves dynamic callers untouched).
  const disp = dispatchKeyUnderCursor(parsed, index, pos);
  if (disp) {
    if (!isValidKey(newName)) return null;
    const sites = [...index.caseTargets(disp.func, disp.key), ...index.dispatchCallerSites(disp.func, disp.key)];
    return dedupe(sites.map((s) => ({ file: s.file, range: innerRange(s.range), newText: newName })));
  }
  return null;
}

/** Drop edits that target the same location twice. */
function dedupe(edits: RenameEdit[]): RenameEdit[] {
  const seen = new Set<string>();
  return edits.filter((e) => {
    const key = `${e.file}:${e.range.start.line}:${e.range.start.character}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
