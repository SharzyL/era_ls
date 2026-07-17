import { type DocumentSymbol, SymbolKind } from "vscode-languageserver-types";
import type { FuncSym, ParsedFile } from "../../core/ast.js";
import type { Range } from "../../core/diagnostics.js";

/** Hierarchical document symbols: functions (with labels), ERH macros/globals. */
export function documentSymbols(parsed: ParsedFile): DocumentSymbol[] {
  const out: DocumentSymbol[] = [];

  for (const fn of parsed.functions) {
    const children: DocumentSymbol[] = [];
    for (const labels of fn.labels.values()) {
      for (const label of labels) {
        children.push(symbol(`$${label.name}`, undefined, SymbolKind.Key, label.nameRange, label.nameRange));
      }
    }
    out.push(
      symbol(fn.name, funcDetail(fn), SymbolKind.Function, funcRange(fn), fn.nameRange, children),
    );
  }
  for (const d of parsed.defines) {
    out.push(symbol(d.name, undefined, SymbolKind.Constant, d.nameRange, d.nameRange));
  }
  for (const g of parsed.globals) {
    out.push(symbol(g.name, undefined, SymbolKind.Variable, g.nameRange, g.nameRange));
  }
  return out;
}

export interface SymbolHit {
  name: string;
  file: string;
  range: Range;
  kind: SymbolKind;
}

/** Workspace-wide function search (case-insensitive substring; "" → all). */
export function workspaceSymbols(index: { eachFunction(fn: (d: { name: string; file: string; nameRange: Range }) => void): void }, query: string): SymbolHit[] {
  const q = query.toUpperCase();
  const out: SymbolHit[] = [];
  index.eachFunction((d) => {
    if (q.length === 0 || d.name.toUpperCase().includes(q)) {
      out.push({ name: d.name, file: d.file, range: d.nameRange, kind: SymbolKind.Function });
    }
  });
  return out;
}

function funcDetail(fn: FuncSym): string | undefined {
  const parts: string[] = [];
  if (fn.attrs.isMethod) parts.push(fn.attrs.methodType === "str" ? "#FUNCTIONS" : "#FUNCTION");
  if (fn.attrs.isPri) parts.push("#PRI");
  if (fn.attrs.isLater) parts.push("#LATER");
  if (fn.decl.params.length > 0) parts.push(`(${fn.decl.params.length} args)`);
  return parts.length > 0 ? parts.join(" ") : undefined;
}

/** Range spanning the whole function; end char is generous for containment. */
function funcRange(fn: FuncSym): Range {
  return {
    start: { line: fn.startLine, character: 0 },
    end: { line: fn.endLine, character: 4096 },
  };
}

function symbol(
  name: string,
  detail: string | undefined,
  kind: SymbolKind,
  range: Range,
  selectionRange: Range,
  children?: DocumentSymbol[],
): DocumentSymbol {
  return { name, detail, kind, range, selectionRange, children };
}
