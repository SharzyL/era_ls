import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { listGameFiles, readSourceFile } from "../../src/project/scanner.js";

/**
 * Full-corpus regression gate for the tree-sitter grammar, mirroring the LSP's
 * corpus.test.ts. Enabled by pointing ERA_LS_CORPUS at a real game directory
 * and having the `tree-sitter` CLI on PATH (the Nix dev shell provides it).
 * The grammar must parse every ERB/ERH file with no ERROR / MISSING nodes.
 */
const corpus = process.env.ERA_LS_CORPUS;
const grammarDir = fileURLToPath(new URL("../../tree-sitter-era/", import.meta.url));

function hasTreeSitter(): boolean {
  try {
    execFileSync("tree-sitter", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** Files/constructs the grammar cannot yet parse cleanly (pinned baseline). */
const KNOWN_ERRORS: readonly string[] = [];

describe.skipIf(!corpus || !existsSync(corpus) || !hasTreeSitter())("tree-sitter corpus", () => {
  it("parses the whole game with no ERROR/MISSING nodes", () => {
    const files = listGameFiles(corpus as string).filter((f) => f.kind !== "csv");
    // Decode each file (BOM / Shift-JIS aware) to UTF-8 temp files so tree-sitter
    // sees the same text the LSP does.
    const dir = mkdtempSync(join(tmpdir(), "era-ts-corpus-"));
    const paths: string[] = [];
    const origin = new Map<string, string>();
    files.forEach((f, i) => {
      const text = readSourceFile(f.path, f.kind).decoded.text;
      const out = join(dir, `${i}.erb`);
      writeFileSync(out, text);
      paths.push(out);
      origin.set(`${i}.erb`, f.path);
    });

    let output = "";
    try {
      output = execFileSync("tree-sitter", ["parse", "-q", ...paths], {
        cwd: grammarDir,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string };
      output = `${err.stdout ?? ""}${err.stderr ?? ""}`;
    }

    const bad = output
      .split("\n")
      .filter((l) => /\((ERROR|MISSING)\b/.test(l))
      .map((l) => {
        const base = /([0-9]+\.erb)/.exec(l)?.[1];
        return base ? l.replace(base, origin.get(base) ?? base) : l;
      })
      .filter((l) => !KNOWN_ERRORS.some((k) => l.includes(k)));

    expect(files.length).toBeGreaterThan(300);
    expect(bad, bad.slice(0, 25).join("\n")).toEqual([]);
  });
});
