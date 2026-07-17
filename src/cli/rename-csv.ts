import { readFileSync, writeFileSync } from "node:fs";
import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import pc from "picocolors";
import { type Expr, type StmtArgs, walkExpr } from "../core/ast.js";
import type { Range } from "../core/diagnostics.js";
import { decodeBuffer, encodeText } from "../core/encoding.js";
import { isIdentChar } from "../core/lexer.js";
import { normalizeName } from "../core/text.js";
import { parseSource } from "../core/parse.js";
import { parseNameCsv } from "../project/csv.js";
import { ProjectIndex } from "../project/index.js";
import { listGameFiles, readSourceFile } from "../project/scanner.js";
import { applyEdits, type TextEdit } from "./edit.js";

export interface RenameSpec {
  type: string;
  orig: string;
  after: string;
  line: number;
}

export interface Occurrence {
  file: string;
  range: Range;
}

export type RenameStatus = "ok" | "unknown-type" | "not-found" | "invalid-name";

export interface CsvRenameResult {
  spec: RenameSpec;
  family: string | null;
  status: RenameStatus;
  warnings: string[];
  csvEdit: Occurrence | null;
  useEdits: Occurrence[];
  stringWarnings: Occurrence[];
}

// ---------------------------------------------------------------------------
// Pure logic
// ---------------------------------------------------------------------------

/** Parse a `type,orig,after` rename table. `;`/`#` lines and blanks skipped. */
export function parseRenames(text: string): { specs: RenameSpec[]; malformed: number[] } {
  const specs: RenameSpec[] = [];
  const malformed: number[] = [];
  const stripped = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  stripped.split(/\r\n|\r|\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line.length === 0 || line.startsWith(";") || line.startsWith("#")) return;
    const parts = line.split(",").map((s) => s.trim());
    if (parts.length < 3 || !parts[0] || !parts[1] || !parts[2]) {
      malformed.push(i);
      return;
    }
    specs.push({ type: parts[0], orig: parts[1], after: parts[2], line: i });
  });
  return { specs, malformed };
}

function isIdentName(name: string): boolean {
  return name.length > 0 && [...name].every(isIdentChar);
}

/** Resolve a `<type>` field (CSV basename or variable name) to a CSV family. */
function resolveFamily(index: ProjectIndex, type: string): string | null {
  const t = normalizeName(type);
  if (index.csvNames(t)) return t;
  const fam = index.variableCsv(type);
  if (fam && index.csvNames(normalizeName(fam))) return normalizeName(fam);
  return null;
}

/** Plan every rename against the index; `strings` maps a name to its literal uses. */
export function planCsvRenames(
  specs: RenameSpec[],
  index: ProjectIndex,
  strings: Map<string, Occurrence[]>,
): CsvRenameResult[] {
  return specs.map((spec): CsvRenameResult => {
    const empty = { spec, csvEdit: null, useEdits: [], stringWarnings: [], warnings: [] };
    if (!isIdentName(spec.after)) return { ...empty, family: null, status: "invalid-name" };
    const family = resolveFamily(index, spec.type);
    if (!family) return { ...empty, family: null, status: "unknown-type" };

    const csvDef = index.csvNameDef(family, spec.orig);
    const uses = index.csvConstantUses(family, spec.orig);
    if (!csvDef && uses.length === 0) return { ...empty, family, status: "not-found" };

    const warnings: string[] = [];
    if (index.csvNameDef(family, spec.after)) {
      warnings.push(`"${spec.after}" already exists in ${family}.csv (rename would create a duplicate)`);
    }
    if (!csvDef) warnings.push(`"${spec.orig}" is used but not defined in ${family}.csv`);

    return {
      spec,
      family,
      status: "ok",
      warnings,
      csvEdit: csvDef ? { file: csvDef.file, range: csvDef.range } : null,
      useEdits: uses.map((u) => ({ file: u.file, range: u.range })),
      stringWarnings: strings.get(spec.orig) ?? [],
    };
  });
}

/** Record every plain string literal whose value is in `wanted`. */
export function collectStringLiterals(
  parsed: ReturnType<typeof parseSource>,
  wanted: Set<string>,
  file: string,
  into: Map<string, Occurrence[]>,
): void {
  const visit = (e: Expr) =>
    walkExpr(e, (x) => {
      if (x.kind === "str" && wanted.has(x.value)) {
        const arr = into.get(x.value) ?? [];
        arr.push({ file, range: x.range });
        into.set(x.value, arr);
      }
    });
  for (const fn of parsed.functions) {
    for (const node of fn.body) {
      if (node.kind === "stmt") for (const e of stmtArgExprs(node.args)) visit(e);
      else if (node.kind === "assign" && node.rhs) visit(node.rhs);
    }
  }
}

function stmtArgExprs(args: StmtArgs): Expr[] {
  switch (args.kind) {
    case "exprs":
      return args.exprs.filter((e): e is Expr => e !== null);
    case "form":
      return [args.form];
    case "forms":
      return args.forms;
    case "callform":
      return [args.target, ...args.args.filter((e): e is Expr => e !== null)];
    case "call":
      return args.args.filter((e): e is Expr => e !== null);
    case "case":
      return args.conds.flatMap((c) => (c.kind === "to" ? [c.from, c.to] : [c.expr]));
    default:
      return [];
  }
}

// ---------------------------------------------------------------------------
// CLI (I/O)
// ---------------------------------------------------------------------------

interface Options {
  apply: boolean;
  strings: boolean;
  format: "pretty" | "json";
}

export function runRenameCsv(argv: string[], fail: (msg: string) => never): void {
  let gameDir: string | undefined;
  let renamesFile: string | undefined;
  const opts: Options = { apply: false, strings: false, format: "pretty" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--apply") opts.apply = true;
    else if (a === "--strings") opts.strings = true;
    else if (a === "--format") {
      const v = argv[++i];
      if (v !== "pretty" && v !== "json") fail(`invalid --format: ${v}`);
      opts.format = v;
    } else if (a.startsWith("-")) fail(`unknown option: ${a}`);
    else if (gameDir === undefined) gameDir = a;
    else if (renamesFile === undefined) renamesFile = a;
    else fail("rename-csv takes <gamedir> <renames.csv>");
  }
  if (!gameDir || !renamesFile) fail("usage: era-ls rename-csv <gamedir> <renames.csv> [--apply] [--strings]");
  const root = resolve(gameDir);
  if (!existsSync(root)) fail(`no such directory: ${root}`);
  if (!existsSync(renamesFile)) fail(`no such file: ${renamesFile}`);

  const { specs, malformed } = parseRenames(decodeBuffer(readFileSync(renamesFile)).text);
  if (specs.length === 0) fail(`no valid "type,orig,after" rows in ${renamesFile}`);
  const wanted = new Set(specs.map((s) => s.orig));

  const index = new ProjectIndex();
  const files = listGameFiles(root);
  for (const f of files) {
    if (f.kind === "csv") {
      index.addCsv(f.path, parseNameCsv(readSourceFile(f.path, f.kind).decoded.text));
    }
  }
  const strings = new Map<string, Occurrence[]>();
  for (const f of files) {
    if (f.kind === "csv") continue;
    const parsed = parseSource(readSourceFile(f.path, f.kind).decoded.text, { kind: f.kind === "erh" ? "erh" : "erb" });
    index.addFile(f.path, f.kind === "erh" ? "erh" : "erb", parsed);
    collectStringLiterals(parsed, wanted, f.path, strings);
  }

  const results = planCsvRenames(specs, index, strings);
  if (opts.format === "json") {
    process.stdout.write(`${JSON.stringify({ results: results.map((r) => jsonResult(r, root)) }, null, 2)}\n`);
  } else {
    report(results, malformed, root, opts);
  }

  if (opts.apply) applyAll(results, opts.strings);

  const failed = results.filter((r) => r.status !== "ok").length + malformed.length;
  process.exit(failed > 0 ? 1 : 0);
}

interface FileEdit extends TextEdit {
  file: string;
}

function editsFor(r: CsvRenameResult, includeStrings: boolean): FileEdit[] {
  const out: FileEdit[] = [];
  if (r.csvEdit) out.push({ file: r.csvEdit.file, range: r.csvEdit.range, newText: r.spec.after });
  for (const u of r.useEdits) out.push({ file: u.file, range: u.range, newText: r.spec.after });
  if (includeStrings) {
    for (const s of r.stringWarnings) out.push({ file: s.file, range: s.range, newText: `"${r.spec.after}"` });
  }
  return out;
}

function applyAll(results: CsvRenameResult[], includeStrings: boolean): void {
  const byFile = new Map<string, { range: Range; newText: string }[]>();
  for (const r of results) {
    if (r.status !== "ok") continue;
    for (const e of editsFor(r, includeStrings)) {
      const arr = byFile.get(e.file) ?? [];
      arr.push({ range: e.range, newText: e.newText });
      byFile.set(e.file, arr);
    }
  }
  let written = 0;
  for (const [file, edits] of byFile) {
    const decoded = decodeBuffer(readFileSync(file));
    const next = applyEdits(decoded.text, edits);
    if (next === decoded.text) continue;
    writeFileSync(file, encodeText(next, decoded.encoding, decoded.hasBom));
    written++;
  }
  process.stdout.write(`\napplied to ${written} file(s).\n`);
}

function report(results: CsvRenameResult[], malformed: number[], root: string, opts: Options): void {
  const rel = (f: string) => relative(root, f);
  let useTotal = 0;
  let strTotal = 0;
  for (const r of results) {
    const s = r.spec;
    if (r.status !== "ok") {
      const why =
        r.status === "unknown-type"
          ? `unknown type "${s.type}" (no matching CSV family)`
          : r.status === "not-found"
            ? `"${s.orig}" not found in ${r.family ?? s.type}`
            : `invalid target name "${s.after}"`;
      process.stdout.write(`${pc.red("✗")} ${s.type},${s.orig},${s.after} — ${why}\n`);
      continue;
    }
    useTotal += r.useEdits.length;
    strTotal += r.stringWarnings.length;
    const files = new Set([...(r.csvEdit ? [r.csvEdit.file] : []), ...r.useEdits.map((u) => u.file)]);
    process.stdout.write(
      `${pc.green("✔")} ${pc.bold(`${r.family}:${s.orig}`)} → ${pc.bold(s.after)}  ` +
        `(${r.csvEdit ? "csv + " : ""}${r.useEdits.length} use(s) in ${files.size} file(s))\n`,
    );
    for (const w of r.warnings) process.stdout.write(`    ${pc.yellow("⚠")} ${w}\n`);
    if (r.stringWarnings.length > 0) {
      process.stdout.write(
        `    ${pc.yellow("⚠")} ${r.stringWarnings.length} string literal(s) "${s.orig}" — possible dynamic reference(s), ${opts.strings ? "will be renamed (--strings)" : "NOT renamed"}:\n`,
      );
      for (const o of r.stringWarnings.slice(0, 8)) {
        process.stdout.write(`        ${pc.cyan(rel(o.file))}:${o.range.start.line + 1}\n`);
      }
      if (r.stringWarnings.length > 8) process.stdout.write(`        … and ${r.stringWarnings.length - 8} more\n`);
    }
  }
  for (const ln of malformed) process.stdout.write(`${pc.red("✗")} malformed row at line ${ln + 1}\n`);
  const mode = opts.apply ? pc.bold("applying") : pc.dim("dry run — pass --apply to write");
  process.stdout.write(`\n${results.filter((r) => r.status === "ok").length} rename(s), ${useTotal} subscript use(s), ${strTotal} string warning(s). ${mode}\n`);
}

function jsonResult(r: CsvRenameResult, root: string) {
  const rel = (o: Occurrence) => ({ file: relative(root, o.file), range: o.range });
  return {
    type: r.spec.type,
    orig: r.spec.orig,
    after: r.spec.after,
    family: r.family,
    status: r.status,
    warnings: r.warnings,
    csv: r.csvEdit ? rel(r.csvEdit) : null,
    uses: r.useEdits.map(rel),
    stringWarnings: r.stringWarnings.map(rel),
  };
}
