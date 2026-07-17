import type { Range } from "../core/diagnostics.js";
import { offsetAt } from "../core/text.js";

export interface TextEdit {
  range: Range;
  newText: string;
}

/**
 * Apply non-overlapping edits to `text`. Offsets are resolved against the
 * original text and applied back-to-front, so earlier positions stay valid.
 */
export function applyEdits(text: string, edits: TextEdit[]): string {
  const resolved = edits
    .map((e) => ({ start: offsetAt(text, e.range.start), end: offsetAt(text, e.range.end), newText: e.newText }))
    .sort((a, b) => b.start - a.start);
  let out = text;
  let prevStart = Number.POSITIVE_INFINITY;
  for (const e of resolved) {
    if (e.end > prevStart) continue; // defensively skip an overlap
    out = out.slice(0, e.start) + e.newText + out.slice(e.end);
    prevStart = e.start;
  }
  return out;
}
