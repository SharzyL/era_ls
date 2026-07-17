import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/core/parse.js";
import { analyzeFile } from "../../src/project/analyze.js";
import { parseNameCsv } from "../../src/project/csv.js";
import { ProjectIndex } from "../../src/project/index.js";
import { listGameFiles, readSourceFile } from "../../src/project/scanner.js";
import { computeSemanticTokens } from "../../src/server/features/semantic.js";

/**
 * Optional whole-corpus robustness gate. Point ERA_LS_CORPUS at any Emuera
 * game directory to exercise the parser, cross-file analysis and semantic-token
 * generation over every ERB/ERH file. It asserts the tool is robust on real,
 * large input — no crashes, no false syntax errors, and well-formed semantic
 * tokens — without encoding any game-specific expectations.
 */
const corpus = process.env.ERA_LS_CORPUS;

describe.skipIf(!corpus || !existsSync(corpus))("corpus robustness", () => {
  it("handles an entire real game without crashing or false syntax errors", () => {
    const dir = corpus as string;
    const files = listGameFiles(dir);
    const index = new ProjectIndex();

    for (const f of files) {
      if (f.kind !== "csv") continue;
      index.addCsv(f.path, parseNameCsv(readSourceFile(f.path, f.kind).decoded.text));
    }
    const sources = files.filter((f) => f.kind !== "csv");
    const parsed = sources.map((f) => {
      const kind = f.kind === "erh" ? "erh" : "erb";
      const p = parseSource(readSourceFile(f.path, f.kind).decoded.text, { kind });
      index.addFile(f.path, kind, p);
      return { f, p };
    });

    const started = performance.now();
    const syntaxErrors: string[] = [];
    const tokenBugs: string[] = [];

    for (const { f, p } of parsed) {
      const text = readSourceFile(f.path, f.kind).decoded.text;
      // Semantic tokens must generate over every real file without throwing,
      // and stay single-line and non-overlapping.
      let prevLine = -1;
      let prevEnd = -1;
      for (const t of computeSemanticTokens(p, text, index)) {
        if (t.length <= 0) tokenBugs.push(`${f.path}:${t.line + 1} non-positive length`);
        if (t.line === prevLine && t.char < prevEnd) tokenBugs.push(`${f.path}:${t.line + 1} overlap`);
        prevLine = t.line;
        prevEnd = t.char + t.length;
      }
      // A real, loadable game is syntactically valid: the parser must not
      // report any hard (error-severity) syntax diagnostic on it.
      for (const d of p.diagnostics) {
        if (d.severity === "error") syntaxErrors.push(`${f.path}:${d.range.start.line + 1} ${d.code} ${d.message}`);
      }
      analyzeFile(p, index, { path: f.path }); // cross-file analysis must not throw on any file
    }
    const elapsed = performance.now() - started;

    expect(sources.length).toBeGreaterThan(0);
    expect(tokenBugs, tokenBugs.slice(0, 25).join("\n")).toEqual([]);
    expect(syntaxErrors, syntaxErrors.slice(0, 25).join("\n")).toEqual([]);
    expect(elapsed).toBeLessThan(sources.length * 30 + 2000); // ~30ms/file budget
  });
});
