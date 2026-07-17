/**
 * Parsers for Emuera CSV definition files. Rows are `index,name` with an
 * optional trailing comment column; `;` starts a comment (whole line or
 * within a field). Text is assumed already decoded (BOM stripped) but a
 * stray leading BOM is tolerated defensively.
 */

import type { Range } from "../core/diagnostics.js";

export interface NameRow {
  index: number;
  name: string;
  /** Position of the name within the CSV file (for go-to-definition). */
  range: Range;
}

export interface SizeRow {
  name: string;
  sizes: number[];
}

function stripBom(s: string): string {
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

/** Cut a field at the first `;` (comment) and trim surrounding whitespace. */
function cleanField(field: string): string {
  const semi = field.indexOf(";");
  const cut = semi === -1 ? field : field.slice(0, semi);
  return cut.trim();
}

function splitLines(text: string): string[] {
  return stripBom(text).split(/\r\n|\r|\n/);
}

const isWs = (c: string) => c === " " || c === "\t" || c === "　";

/** Parse `index,name` definition CSVs (CFLAG, TALENT, ABL, ...). */
export function parseNameCsv(text: string): NameRow[] {
  const rows: NameRow[] = [];
  const lines = splitLines(text);
  for (let ln = 0; ln < lines.length; ln++) {
    const line = lines[ln];
    if (line.trim().length === 0 || line.trimStart().startsWith(";")) continue;
    const comma = line.indexOf(",");
    if (comma === -1) continue;
    const indexText = line.slice(0, comma).trim();
    if (!/^-?\d+$/.test(indexText)) continue;
    // Name column: after the comma, up to the next ',' or ';', trimmed. Track
    // the trimmed span's columns so the name is navigable.
    let s = comma + 1;
    while (s < line.length && isWs(line[s])) s++;
    let e = s;
    while (e < line.length && line[e] !== "," && line[e] !== ";") e++;
    while (e > s && isWs(line[e - 1])) e--;
    if (e <= s) continue; // empty name
    rows.push({
      index: Number(indexText),
      name: line.slice(s, e),
      range: { start: { line: ln, character: s }, end: { line: ln, character: e } },
    });
  }
  return rows;
}

/** Parse VariableSize.csv: `VARNAME,size[,size...]`. */
export function parseVariableSizeCsv(text: string): SizeRow[] {
  const rows: SizeRow[] = [];
  for (const raw of splitLines(text)) {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith(";")) continue;
    const parts = line.split(",").map(cleanField);
    const name = parts[0];
    if (!name) continue;
    const sizes = parts
      .slice(1)
      .filter((p) => /^-?\d+$/.test(p))
      .map(Number);
    if (sizes.length === 0) continue;
    rows.push({ name, sizes });
  }
  return rows;
}
