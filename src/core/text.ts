import type { Position, Range } from "./diagnostics.js";

export interface PhysicalLine {
  /** 0-based physical line number. */
  line: number;
  text: string;
}

/** Split on \r\n, \n or \r. Character offsets within a line are UTF-16 units. */
export function splitPhysicalLines(text: string): PhysicalLine[] {
  const out: PhysicalLine[] = [];
  let start = 0;
  let line = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || c === 13) {
      out.push({ line, text: text.slice(start, i) });
      if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
      start = i + 1;
      line++;
    }
  }
  out.push({ line, text: text.slice(start) });
  return out;
}

/**
 * One segment of a logical line: `text.slice(start, start + length)` of the
 * logical text comes from physical `line` starting at column `column`.
 */
export interface Segment {
  start: number;
  length: number;
  line: number;
  column: number;
}

/**
 * A logical line: usually one physical line, but `{` ... `}` concatenation
 * joins several physical lines with a single space (Emuera EraStreamReader).
 */
export class LogicalLine {
  constructor(
    readonly text: string,
    readonly segments: readonly Segment[],
  ) {}

  static fromPhysical(pl: PhysicalLine): LogicalLine {
    return new LogicalLine(pl.text, [
      { start: 0, length: pl.text.length, line: pl.line, column: 0 },
    ]);
  }

  static concatenated(lines: readonly PhysicalLine[]): LogicalLine {
    const segments: Segment[] = [];
    let text = "";
    for (const pl of lines) {
      if (text.length > 0) text += " ";
      segments.push({ start: text.length, length: pl.text.length, line: pl.line, column: 0 });
      text += pl.text;
    }
    return new LogicalLine(text, segments);
  }

  /** Map an offset in `text` to a document position. */
  posAt(offset: number): Position {
    const segs = this.segments;
    let seg = segs[0];
    for (let i = segs.length - 1; i >= 0; i--) {
      if (offset >= segs[i].start) {
        seg = segs[i];
        break;
      }
    }
    const within = Math.min(Math.max(offset - seg.start, 0), seg.length);
    return { line: seg.line, character: seg.column + within };
  }

  range(start: number, end: number): Range {
    return { start: this.posAt(start), end: this.posAt(end) };
  }

  /** Range covering the whole logical line. */
  fullRange(): Range {
    return this.range(0, this.text.length);
  }
}

/**
 * Character offset of a position in `text`, matching splitPhysicalLines' line
 * counting (CRLF / CR / LF). Used to apply LSP-style edits to a document.
 */
export function offsetAt(text: string, pos: Position): number {
  let line = 0;
  let i = 0;
  while (line < pos.line && i < text.length) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      i++;
      if (text.charCodeAt(i) === 10) i++;
      line++;
    } else if (c === 10) {
      i++;
      line++;
    } else {
      i++;
    }
  }
  return Math.min(i + pos.character, text.length);
}

/** True if `pos` falls within `range` (half-open at the end). */
export function rangeContains(range: Range, pos: Position): boolean {
  if (pos.line < range.start.line || pos.line > range.end.line) return false;
  if (pos.line === range.start.line && pos.character < range.start.character) return false;
  if (pos.line === range.end.line && pos.character > range.end.character) return false;
  return true;
}

const FULL_WIDTH_SPACE = "　";

export function isWhitespaceChar(ch: string, allowFullSpace = true): boolean {
  // U+FEFF (BOM) may survive in editor-sent text that we did not decode
  // ourselves; treat it as whitespace so column offsets stay client-aligned.
  return ch === " " || ch === "\t" || ch === "﻿" || (allowFullSpace && ch === FULL_WIDTH_SPACE);
}

/**
 * One chokepoint for case-insensitive identifier comparison
 * (emuera.config 大文字小文字の違いを無視する:YES).
 */
export function normalizeName(name: string): string {
  return name.toUpperCase();
}
