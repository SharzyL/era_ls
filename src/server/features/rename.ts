import type { ParsedFile } from "../../core/ast.js";
import type { Position, Range } from "../../core/diagnostics.js";
import { isIdentChar } from "../../core/lexer.js";
import type { ProjectIndex } from "../../project/index.js";
import type { DefContext } from "./definition.js";
import { findOccurrences } from "./references.js";

export interface RenameEdit {
  file: string;
  range: Range;
  newText: string;
}

/** True if `name` is a legal ERB identifier (no terminator characters). */
function isValidName(name: string): boolean {
  return name.length > 0 && [...name].every(isIdentChar);
}

/**
 * The range of the renameable symbol under `pos`, or null when the cursor is
 * not on something we can rename completely (builtins, CSV names, `#DEFINE`s,
 * unknown identifiers). Editors call this to gate the rename UI.
 */
export function prepareRename(
  parsed: ParsedFile,
  index: ProjectIndex,
  pos: Position,
  ctx: DefContext,
): Range | null {
  return findOccurrences(parsed, index, pos, ctx)?.hitRange ?? null;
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
