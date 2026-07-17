import { relative } from "node:path";
import pc from "picocolors";
import type { Diagnostic, Severity } from "../core/diagnostics.js";
import { charDisplayWidth } from "../core/width.js";

export interface FileReport {
  path: string;
  encoding: string;
  /** Source text, used to render code snippets. Split on CR/LF/CRLF. */
  text: string;
  diagnostics: Diagnostic[];
}

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2, hint: 3 };

function severityColor(sev: Severity): (s: string) => string {
  switch (sev) {
    case "error":
      return pc.red;
    case "warning":
      return pc.yellow;
    case "info":
      return pc.blue;
    default:
      return pc.dim;
  }
}

export interface ReportOptions {
  cwd: string;
  /** pretty = compiler-style snippets; short = one line each; json = machine. */
  format: "pretty" | "short" | "json";
  /** Minimum severity to display (default: hint = everything). */
  minSeverity?: Severity;
}

export function printReport(reports: FileReport[], opts: ReportOptions): { errors: number; warnings: number } {
  const min = SEVERITY_ORDER[opts.minSeverity ?? "hint"];

  if (opts.format === "json") return printJson(reports, opts);

  let errors = 0;
  let warnings = 0;
  let first = true;
  for (const r of reports) {
    for (const d of r.diagnostics) {
      if (d.severity === "error") errors++;
      else if (d.severity === "warning") warnings++;
    }
    const shown = r.diagnostics
      .filter((d) => SEVERITY_ORDER[d.severity] <= min)
      .sort((a, b) => a.range.start.line - b.range.start.line || a.range.start.character - b.range.start.character);
    if (shown.length === 0) continue;
    const rel = relative(opts.cwd, r.path);
    const lines = splitLines(r.text);
    for (const d of shown) {
      if (opts.format === "short") {
        const pos = `${d.range.start.line + 1}:${d.range.start.character + 1}`;
        process.stdout.write(
          `${pc.cyan(rel)}:${pos} ${severityColor(d.severity)(d.severity)} ${pc.dim(d.code)} ${d.message}\n`,
        );
      } else {
        if (!first) process.stdout.write("\n");
        process.stdout.write(renderSnippet(d, rel, lines));
        first = false;
      }
    }
  }
  if (opts.format === "pretty" && !first) process.stdout.write("\n");
  process.stdout.write(`${summaryLine(errors, warnings)}\n`);
  return { errors, warnings };
}

function printJson(reports: FileReport[], opts: ReportOptions): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  const files = reports
    .filter((r) => r.diagnostics.length > 0)
    .map((r) => ({
      path: relative(opts.cwd, r.path),
      encoding: r.encoding,
      diagnostics: r.diagnostics.map((d) => ({
        code: d.code,
        severity: d.severity,
        message: d.message,
        range: d.range,
      })),
    }));
  for (const r of reports) {
    for (const d of r.diagnostics) {
      if (d.severity === "error") errors++;
      else if (d.severity === "warning") warnings++;
    }
  }
  process.stdout.write(`${JSON.stringify({ files, errors, warnings }, null, 2)}\n`);
  return { errors, warnings };
}

function summaryLine(errors: number, warnings: number): string {
  const s = `${errors} error(s), ${warnings} warning(s)`;
  return errors > 0 ? pc.red(s) : warnings > 0 ? pc.yellow(s) : pc.green(s);
}

/** Split like core/text.splitPhysicalLines: on CRLF, LF, or lone CR. */
function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

/**
 * Render a single diagnostic as a compiler-style block:
 *
 *   error[ERA121]: IF is not closed by ENDIF before the function ends
 *     --> ERB/foo.ERB:2:1
 *      |
 *    2 |     IF X
 *      |     ^^ IF is not closed by ENDIF before the function ends
 */
export function renderSnippet(d: Diagnostic, relPath: string, lines: string[]): string {
  const color = severityColor(d.severity);
  const startLine = d.range.start.line;
  const endLine = d.range.end.line;
  const lineNoText = String(startLine + 1);
  const gutter = " ".repeat(lineNoText.length);
  const bar = pc.dim("|");

  const header = `${pc.bold(color(d.severity))}${pc.bold(`[${d.code}]`)}: ${d.message}\n`;
  const loc = `${gutter}${pc.dim("-->")} ${pc.cyan(relPath)}:${startLine + 1}:${d.range.start.character + 1}\n`;

  const src = lines[startLine] ?? "";
  const startCol = clamp(d.range.start.character, 0, src.length);
  // A single-line range underlines [start, end); a multi-line range
  // underlines from start to the end of the first line, with a '...' note.
  const endCol = endLine === startLine ? clamp(d.range.end.character, startCol, src.length) : src.length;

  const caret = buildCaretLine(src, startCol, endCol);
  const multi = endLine > startLine ? pc.dim(" ...") : "";

  const out =
    header +
    loc +
    `${gutter} ${bar}\n` +
    `${pc.dim(lineNoText)} ${bar} ${src}\n` +
    `${gutter} ${bar} ${color(caret)}${multi}\n`;
  return out;
}

/**
 * Build the caret underline for [startCol, endCol) (UTF-16 offsets into
 * `src`). Preserves tabs so alignment matches the source line's tab stops,
 * and widens carets/spaces to match full-width character display width.
 */
function buildCaretLine(src: string, startCol: number, endCol: number): string {
  let out = "";
  for (const ch of src.slice(0, startCol)) {
    out += ch === "\t" ? "\t" : " ".repeat(charDisplayWidth(ch.codePointAt(0) ?? 0));
  }
  let carets = 0;
  for (const ch of src.slice(startCol, endCol)) {
    if (ch === "\t") {
      out += "\t";
    } else {
      out += "^".repeat(charDisplayWidth(ch.codePointAt(0) ?? 0));
    }
    carets++;
  }
  if (carets === 0) out += "^"; // zero-width range
  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
