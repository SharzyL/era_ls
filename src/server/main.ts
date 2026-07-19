import { readFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  type CompletionItem,
  createConnection,
  type Diagnostic as LspDiagnostic,
  DiagnosticSeverity,
  type Hover,
  type InitializeParams,
  type Location,
  LSPErrorCodes,
  MarkupKind,
  ProposedFeatures,
  ResponseError,
  SemanticTokensBuilder,
  type SymbolInformation,
  SymbolKind,
  TextDocuments,
  TextDocumentSyncKind,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { ParsedFile } from "../core/ast.js";
import type { Diagnostic, Range, Severity } from "../core/diagnostics.js";
import { decodeBuffer } from "../core/encoding.js";
import type { CallSite } from "../project/index.js";
import { computeCompletions } from "./features/completion.js";
import { findDefinition } from "./features/definition.js";
import { findHover } from "./features/hover.js";
import { findReferences } from "./features/references.js";
import { computeRename, dispatchRenameBlock, prepareRename, type RenameBlock, renameBlock } from "./features/rename.js";
import {
  computeSemanticTokens,
  TOKEN_MODIFIERS,
  TOKEN_TYPES,
  type TokenModifier,
  type TokenType,
} from "./features/semantic.js";
import { documentSymbols, workspaceSymbols } from "./features/symbols.js";
import { findGameRoot, Workspace } from "./workspace.js";

// Bind stdio explicitly so `era-ls lsp` works without a `--stdio` argument.
const connection = createConnection(ProposedFeatures.all, process.stdin, process.stdout);
const documents = new TextDocuments(TextDocument);
const workspace = new Workspace();

const SEVERITY: Record<Severity, DiagnosticSeverity> = {
  error: DiagnosticSeverity.Error,
  warning: DiagnosticSeverity.Warning,
  info: DiagnosticSeverity.Information,
  hint: DiagnosticSeverity.Hint,
};

function uriToPath(uri: string): string {
  return uri.startsWith("file:") ? fileURLToPath(uri) : uri;
}

function toLspDiagnostic(d: Diagnostic): LspDiagnostic {
  return {
    range: d.range,
    severity: SEVERITY[d.severity],
    code: d.code,
    source: "era_ls",
    message: d.message,
  };
}

connection.onInitialize((params: InitializeParams) => {
  workspace.unusedChecks = (params.initializationOptions as { unusedChecks?: boolean } | undefined)?.unusedChecks === true;
  const start = pickRoot(params);
  if (start) workspace.loadFromDisk(findGameRoot(start));
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Full,
      documentSymbolProvider: true,
      definitionProvider: true,
      workspaceSymbolProvider: true,
      referencesProvider: true,
      hoverProvider: true,
      renameProvider: { prepareProvider: true },
      completionProvider: { triggerCharacters: [":"] },
      semanticTokensProvider: {
        legend: { tokenTypes: [...TOKEN_TYPES], tokenModifiers: [...TOKEN_MODIFIERS] },
        full: true,
      },
    },
  };
});

const TYPE_INDEX = new Map<TokenType, number>(TOKEN_TYPES.map((t, i) => [t, i]));
const MOD_BIT = new Map<TokenModifier, number>(TOKEN_MODIFIERS.map((m, i) => [m, 1 << i]));

function modBits(mods: TokenModifier[] | undefined): number {
  let bits = 0;
  for (const m of mods ?? []) bits |= MOD_BIT.get(m) ?? 0;
  return bits;
}

/** Local variable names of the function enclosing `line`, if any. */
function localsAt(parsed: ParsedFile, line: number): string[] {
  for (const fn of parsed.functions) {
    if (line >= fn.startLine && line <= fn.endLine) {
      return [...fn.locals.values()].map((l) => l.name);
    }
  }
  return [];
}

function pickRoot(params: InitializeParams): string | undefined {
  const folder = params.workspaceFolders?.[0]?.uri;
  if (folder) return uriToPath(folder);
  if (params.rootUri) return uriToPath(params.rootUri);
  if (params.rootPath) return params.rootPath;
  return undefined;
}

function publish(uri: string): void {
  const doc = documents.get(uri);
  if (!doc) return;
  const path = uriToPath(uri);
  const parsed = workspace.updateDocument(path, doc.getText());
  // Revalidate every open document: a change here can resolve/break calls elsewhere.
  connection.sendDiagnostics({ uri, diagnostics: workspace.diagnostics(path, parsed).map(toLspDiagnostic) });
  for (const otherPath of workspace.openPaths()) {
    if (otherPath === path) continue;
    const otherParsed = workspace.parsedOf(otherPath);
    if (!otherParsed) continue;
    connection.sendDiagnostics({
      uri: pathToFileURL(otherPath).toString(),
      diagnostics: workspace.diagnostics(otherPath, otherParsed).map(toLspDiagnostic),
    });
  }
}

documents.onDidChangeContent((change) => publish(change.document.uri));
documents.onDidClose((event) => {
  const path = uriToPath(event.document.uri);
  workspace.closeDocument(path);
  connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
});

connection.onDocumentSymbol((params) => {
  const parsed = workspace.parsedOf(uriToPath(params.textDocument.uri));
  return parsed ? documentSymbols(parsed) : [];
});

connection.onDefinition((params): Location[] => {
  const path = uriToPath(params.textDocument.uri);
  const parsed = workspace.parsedOf(path);
  if (!parsed) return [];
  return findDefinition(parsed, workspace.index, params.position, { path }).map((d) => ({
    uri: pathToFileURL(d.file).toString(),
    range: d.range,
  }));
});

connection.onWorkspaceSymbol((params): SymbolInformation[] => {
  return workspaceSymbols(workspace.index, params.query).map((s) => ({
    name: s.name,
    kind: SymbolKind.Function,
    location: { uri: pathToFileURL(s.file).toString(), range: s.range },
  }));
});

connection.onReferences((params): Location[] => {
  const path = uriToPath(params.textDocument.uri);
  const parsed = workspace.parsedOf(path);
  if (!parsed) return [];
  const refs = findReferences(parsed, workspace.index, params.position, { path }, params.context.includeDeclaration);
  return refs.map((r) => ({ uri: pathToFileURL(r.file).toString(), range: r.range }));
});

connection.onPrepareRename((params) => {
  const path = uriToPath(params.textDocument.uri);
  const parsed = workspace.parsedOf(path);
  if (!parsed) return null;
  const r = prepareRename(parsed, workspace.index, params.position, { path });
  if (r && "kind" in r) throw new ResponseError(LSPErrorCodes.RequestFailed, blockMessage(r));
  return r;
});

connection.onRenameRequest(async (params) => {
  const path = uriToPath(params.textDocument.uri);
  const parsed = workspace.parsedOf(path);
  if (!parsed) return null;
  const edits = computeRename(parsed, workspace.index, params.position, { path }, params.newName);
  if (!edits) {
    // No edits: explain why (blocked symbol), else it was an invalid new name.
    const block = renameBlock(parsed, workspace.index, params.position);
    if (block) throw new ResponseError(LSPErrorCodes.RequestFailed, blockMessage(block));
    throw new ResponseError(LSPErrorCodes.RequestFailed, `"${params.newName}" is not a valid name here`);
  }
  // An unsafe dispatch key: confirm before forcing. Dynamic/variable callers
  // can't be updated, so a forced rename only touches the findable sites.
  const unsafe = dispatchRenameBlock(parsed, workspace.index, params.position);
  if (unsafe && unsafe.kind === "dispatch-unsafe") {
    const choice = await connection.window.showWarningMessage(
      forceConfirmMessage(unsafe),
      { title: "Rename anyway" },
      { title: "Cancel" },
    );
    if (choice?.title !== "Rename anyway") return null; // cancelled / dismissed → no change
    void connection.window.showWarningMessage(
      `Renamed "${unsafe.key}" at ${edits.length} site(s); ${unsafe.total} dynamic/variable caller(s) were left unchanged and may need manual fixing.`,
    );
  }
  const changes: Record<string, { range: Range; newText: string }[]> = {};
  for (const e of edits) {
    const uri = pathToFileURL(e.file).toString();
    if (!changes[uri]) changes[uri] = [];
    changes[uri].push({ range: e.range, newText: e.newText });
  }
  return { changes };
});

/** A concise confirm prompt for forcing a rename past unsafe dispatch callers. */
function forceConfirmMessage(b: Extract<RenameBlock, { kind: "dispatch-unsafe" }>): string {
  const eg = b.examples[0] ? ` (e.g. ${renderSite(b.examples[0])})` : b.dynamic ? ` (e.g. TRYCALLFORM ${b.func}{…})` : "";
  const n = b.total > 0 ? `${b.total} caller(s)` : "some callers";
  return `Renaming "${b.key}": ${n} pass a variable or dynamic argument${eg} and can't be updated — dispatch may break at runtime. Rename anyway?`;
}

/** A human-readable reason a rename is blocked, with concrete call examples. */
function blockMessage(b: RenameBlock): string {
  switch (b.kind) {
    case "builtin":
      return "Cannot rename a builtin — its name is defined by Emuera, not this project.";
    case "define":
      return "Cannot rename a #DEFINE macro here.";
    case "dispatch-unsafe": {
      const shown = b.examples.slice(0, 3).map(renderSite);
      const rest = b.total - shown.length;
      const lines = [
        `Can't rename dispatch key "${b.key}": @${b.func} is called with a variable or dynamic argument, so those`,
        "callers can't be updated and renaming the CASE would break dispatch.",
      ];
      if (shown.length) {
        lines.push("", ...shown);
        if (rest > 0) lines.push(`(and ${rest} more call${rest === 1 ? "" : "s"})`);
      } else if (b.dynamic) {
        lines.push("", `e.g. a dynamic TRYCALLFORM ${b.func}{…} target`);
      }
      return lines.join("\n");
    }
  }
}

/** `<path>:<line> <source>` for a call site (open buffer if any, else disk). */
function renderSite(site: CallSite): string {
  const loc = `${workspace.root ? relative(workspace.root, site.file) : site.file}:${site.range.start.line + 1}`;
  const text = documents.get(pathToFileURL(site.file).toString())?.getText() ?? readDisk(site.file);
  const line = text?.split(/\r\n|\r|\n/)[site.range.start.line];
  return line ? `${loc} ${line.trim()}` : loc;
}

function readDisk(file: string): string | undefined {
  try {
    return decodeBuffer(readFileSync(file)).text;
  } catch {
    return undefined;
  }
}

connection.onHover((params): Hover | null => {
  const parsed = workspace.parsedOf(uriToPath(params.textDocument.uri));
  if (!parsed) return null;
  const h = findHover(parsed, workspace.index, params.position);
  if (!h) return null;
  return { contents: { kind: MarkupKind.Markdown, value: h.markdown }, range: h.range };
});

connection.onCompletion((params): CompletionItem[] => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return [];
  const prefix = doc.getText({ start: { line: params.position.line, character: 0 }, end: params.position });
  const parsed = workspace.parsedOf(uriToPath(params.textDocument.uri));
  const locals = parsed ? localsAt(parsed, params.position.line) : [];
  return computeCompletions(prefix, prefix.length, workspace.index, locals);
});

connection.languages.semanticTokens.on((params) => {
  const doc = documents.get(params.textDocument.uri);
  const parsed = workspace.parsedOf(uriToPath(params.textDocument.uri));
  const builder = new SemanticTokensBuilder();
  if (doc && parsed) {
    for (const t of computeSemanticTokens(parsed, doc.getText(), workspace.index)) {
      builder.push(t.line, t.char, t.length, TYPE_INDEX.get(t.type) ?? 0, modBits(t.mods));
    }
  }
  return builder.build();
});

// Fallback: if a file opens before initialize established a root, try to locate
// the game root from the document's own directory.
documents.onDidOpen((event) => {
  if (!workspace.root) {
    const path = uriToPath(event.document.uri);
    workspace.loadFromDisk(findGameRoot(dirname(path)));
  }
});

documents.listen(connection);
connection.listen();
