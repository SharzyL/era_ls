import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Severity } from "../core/diagnostics.js";
import { parseSource } from "../core/parse.js";
import { analyzeFile } from "../project/analyze.js";
import { parseNameCsv } from "../project/csv.js";
import { ProjectIndex } from "../project/index.js";
import { listGameFiles, readSourceFile } from "../project/scanner.js";
import { type FileReport, printReport } from "./report.js";
import { runRenameCsv } from "./rename-csv.js";

const USAGE = `era_ls — LSP server and static checker for ERB (Emuera)

Usage:
  era-ls check <gamedir> [--format pretty|short|json] [--min-severity error|warning|info|hint] [--unused]
  era-ls rename-csv <gamedir> <renames.csv> [--apply] [--strings] [--force] [--format pretty|json]
  era-ls lsp
  era-ls --help

check       Statically check all ERB/ERH files under <gamedir>/ERB.
            Exits 1 when errors are found, 2 on usage errors. --unused adds
            opt-in hints for uncalled functions and unreachable dispatch CASEs
            (suppressed wherever dynamic dispatch defeats the analysis).
rename-csv  Batch-rename from a "type,orig,after" table. A CSV type (family or
            variable name) renames the CSV row plus every VAR:name subscript use
            project-wide. A "@FUNC" type renames a SELECTCASE dispatch key: the
            CASE "orig" branch of @FUNC and every literal FUNC("orig") caller
            (skipped when @FUNC has variable/dynamic callers, which can't be
            resolved statically — pass --force to rename the findable sites
            anyway and report the rest). Dry run by default; --apply writes
            (encoding-preserving), --strings also renames matching string
            literals. Warns about occurrences that may be dynamic references.
lsp         Run as an LSP server on stdio.
`;

function fail(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

function runCheck(argv: string[]): void {
  let gameDir: string | undefined;
  let format: "pretty" | "short" | "json" = "pretty";
  let minSeverity: Severity = "hint";
  let unused = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--format") {
      const v = argv[++i];
      if (v !== "pretty" && v !== "short" && v !== "json") fail(`invalid --format: ${v}`);
      format = v;
    } else if (a === "--min-severity") {
      const v = argv[++i];
      if (v !== "error" && v !== "warning" && v !== "info" && v !== "hint") fail(`invalid --min-severity: ${v}`);
      minSeverity = v;
    } else if (a === "--unused") {
      unused = true;
    } else if (a.startsWith("-")) {
      fail(`unknown option: ${a}`);
    } else if (gameDir === undefined) {
      gameDir = a;
    } else {
      fail("check takes exactly one <gamedir>");
    }
  }
  if (!gameDir) fail(USAGE);
  const root = resolve(gameDir);
  if (!existsSync(root)) fail(`no such directory: ${root}`);

  const files = listGameFiles(root);
  const sources = files.filter((f) => f.kind === "erb" || f.kind === "erh");
  if (sources.length === 0) fail(`no ERB files found under ${root}/ERB`);

  const started = performance.now();
  const index = new ProjectIndex();

  // Pass 1a: CSV name families (for subscript validation).
  for (const f of files) {
    if (f.kind !== "csv") continue;
    const src = readSourceFile(f.path, f.kind);
    index.addCsv(f.path, parseNameCsv(src.decoded.text));
  }

  // Pass 1b: parse every ERB/ERH file and register it in the index.
  const parsedFiles = sources.map((f) => {
    const src = readSourceFile(f.path, f.kind);
    const kind = f.kind === "erh" ? "erh" : "erb";
    const parsed = parseSource(src.decoded.text, { kind });
    index.addFile(f.path, kind, parsed);
    return { path: f.path, kind, encoding: src.decoded.encoding, text: src.decoded.text, parsed };
  });

  // Pass 2: cross-file analysis, merged with the file's own syntax diagnostics.
  const reports: FileReport[] = parsedFiles.map((f) => ({
    path: f.path,
    encoding: f.encoding,
    text: f.text,
    diagnostics: [...f.parsed.diagnostics, ...analyzeFile(f.parsed, index, { path: f.path }, { unused })],
  }));
  const elapsed = performance.now() - started;

  const { errors } = printReport(reports, { cwd: process.cwd(), format, minSeverity });
  if (format === "pretty") {
    process.stdout.write(`checked ${sources.length} files in ${elapsed.toFixed(0)}ms\n`);
  }
  process.exit(errors > 0 ? 1 : 0);
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "check":
      runCheck(rest);
      break;
    case "rename-csv":
      runRenameCsv(rest, fail);
      break;
    case "lsp":
      await import("../server/main.js");
      break;
    case "--help":
    case "-h":
    case "help":
    case undefined:
      process.stdout.write(USAGE);
      break;
    default:
      fail(`unknown command: ${cmd}\n\n${USAGE}`);
  }
}

void main();
