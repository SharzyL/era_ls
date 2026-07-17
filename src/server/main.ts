import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname } from "node:path";
import {
  type CompletionItem,
  createConnection,
  type Diagnostic as LspDiagnostic,
  DiagnosticSeverity,
  type Hover,
  type InitializeParams,
  type Location,
  MarkupKind,
  ProposedFeatures,
  SemanticTokensBuilder,
  type SymbolInformation,
  SymbolKind,
  TextDocuments,
  TextDocumentSyncKind,
} from "vscode-languageserver/node";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { ParsedFile } from "../core/ast.js";
import type { Diagnostic, Range, Severity } from "../core/diagnostics.js";
import { computeCompletions } from "./features/completion.js";
import { findDefinition } from "./features/definition.js";
import { findHover } from "./features/hover.js";
import { findReferences } from "./features/references.js";
import { computeRename, prepareRename } from "./features/rename.js";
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
  return prepareRename(parsed, workspace.index, params.position, { path });
});

connection.onRenameRequest((params) => {
  const path = uriToPath(params.textDocument.uri);
  const parsed = workspace.parsedOf(path);
  if (!parsed) return null;
  const edits = computeRename(parsed, workspace.index, params.position, { path }, params.newName);
  if (!edits) return null;
  const changes: Record<string, { range: Range; newText: string }[]> = {};
  for (const e of edits) {
    const uri = pathToFileURL(e.file).toString();
    if (!changes[uri]) changes[uri] = [];
    changes[uri].push({ range: e.range, newText: e.newText });
  }
  return { changes };
});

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
