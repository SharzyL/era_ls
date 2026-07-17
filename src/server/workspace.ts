import { existsSync, statSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import type { ParsedFile } from "../core/ast.js";
import type { Diagnostic } from "../core/diagnostics.js";
import { parseSource } from "../core/parse.js";
import { analyzeFile } from "../project/analyze.js";
import { parseNameCsv } from "../project/csv.js";
import { ProjectIndex } from "../project/index.js";
import { listGameFiles, readSourceFile } from "../project/scanner.js";

type Kind = "erb" | "erh";

function kindOf(path: string): Kind {
  return extname(path).toUpperCase() === ".ERH" ? "erh" : "erb";
}

/**
 * Ascend from `start` to the nearest directory that contains both ERB/ and
 * CSV/ (the Emuera game root). Falls back to `start` when none is found.
 */
export function findGameRoot(start: string): string {
  let dir = start;
  for (let i = 0; i < 40; i++) {
    if (existsSync(join(dir, "ERB")) && existsSync(join(dir, "CSV"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return start;
}

/**
 * Holds the project index and open-document overlays. Disk content seeds the
 * index at startup; editor buffers overlay it as they open/change.
 */
export class Workspace {
  readonly index = new ProjectIndex();
  private readonly open = new Map<string, { text: string; parsed: ParsedFile; kind: Kind }>();
  root: string | undefined;
  /** Opt-in "unused" lints; enabled via `initializationOptions.unusedChecks`. */
  unusedChecks = false;

  /** Scan a game directory and index every ERB/ERH/CSV file from disk. */
  loadFromDisk(root: string): void {
    this.root = root;
    const files = listGameFiles(root);
    for (const f of files) {
      if (f.kind === "csv") {
        try {
          this.index.addCsv(f.path, parseNameCsv(readSourceFile(f.path, f.kind).decoded.text));
        } catch {
          // unreadable CSV: skip
        }
        continue;
      }
      try {
        const kind = kindOf(f.path);
        const parsed = parseSource(readSourceFile(f.path, f.kind).decoded.text, { kind });
        this.index.addFile(f.path, kind, parsed);
      } catch {
        // unreadable ERB: skip
      }
    }
  }

  /** An editor buffer opened or changed; overlay its content on the index. */
  updateDocument(path: string, text: string): ParsedFile {
    const kind = kindOf(path);
    const parsed = parseSource(text, { kind });
    this.index.addFile(path, kind, parsed);
    this.open.set(path, { text, parsed, kind });
    return parsed;
  }

  /** Editor buffer closed; revert the index entry to the on-disk version. */
  closeDocument(path: string): void {
    this.open.delete(path);
    const kind = kindOf(path);
    try {
      if (!existsSync(path) || !statSync(path).isFile()) {
        this.index.removeFile(path);
        return;
      }
      const parsed = parseSource(readSourceFile(path, kind).decoded.text, { kind });
      this.index.addFile(path, kind, parsed);
    } catch {
      this.index.removeFile(path);
    }
  }

  parsedOf(path: string): ParsedFile | undefined {
    return this.open.get(path)?.parsed;
  }

  openPaths(): string[] {
    return [...this.open.keys()];
  }

  /** File-local syntax diagnostics plus cross-file analysis. */
  diagnostics(path: string, parsed: ParsedFile): Diagnostic[] {
    return [...parsed.diagnostics, ...analyzeFile(parsed, this.index, { path }, { unused: this.unusedChecks })];
  }
}
