import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { decodeBuffer, type DecodedFile } from "../core/encoding.js";

export interface SourceFile {
  /** Absolute path. */
  path: string;
  kind: "erb" | "erh" | "csv";
  decoded: DecodedFile;
}

const KIND_BY_EXT: Record<string, SourceFile["kind"]> = {
  ".ERB": "erb",
  ".ERH": "erh",
  ".CSV": "csv",
};

function kindOf(name: string): SourceFile["kind"] | undefined {
  const dot = name.lastIndexOf(".");
  if (dot < 0) return undefined;
  return KIND_BY_EXT[name.slice(dot).toUpperCase()];
}

/** Recursively list ERB/ERH (under ERB/) and CSV (under CSV/) files. */
export function listGameFiles(gameDir: string): { path: string; kind: SourceFile["kind"] }[] {
  const out: { path: string; kind: SourceFile["kind"] }[] = [];
  for (const sub of ["ERB", "CSV"]) {
    const root = join(gameDir, sub);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(root);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    walk(root, out);
  }
  // Emuera sorts load order by filename (config: ソートする:YES).
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

function walk(dir: string, out: { path: string; kind: SourceFile["kind"] }[]): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    const p = join(dir, name);
    let st: ReturnType<typeof statSync>;
    try {
      st = statSync(p);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walk(p, out);
      continue;
    }
    const kind = kindOf(name);
    if (kind) out.push({ path: p, kind });
  }
}

export function readSourceFile(path: string, kind: SourceFile["kind"]): SourceFile {
  const decoded = decodeBuffer(readFileSync(path));
  return { path, kind, decoded };
}
