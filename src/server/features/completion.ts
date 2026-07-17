import { type CompletionItem, CompletionItemKind } from "vscode-languageserver-types";
import { COMMANDS, METHODS, VARIABLES } from "../../builtins/index.js";
import { isIdentChar } from "../../core/lexer.js";
import { normalizeName } from "../../core/text.js";
import type { ProjectIndex } from "../../project/index.js";

export type CompletionContext =
  | { kind: "lineStart"; fragment: string }
  | { kind: "callTarget"; fragment: string }
  | { kind: "gotoTarget"; fragment: string }
  | { kind: "csvSub"; base: string; fragment: string }
  | { kind: "expr"; fragment: string };

const CALL_FAMILY = new Set(["CALL", "CALLF", "TRYCALL", "JUMP", "TRYJUMP", "TRYCCALL", "TRYCJUMP"]);
const GOTO_FAMILY = new Set(["GOTO", "TRYGOTO", "TRYCGOTO"]);

/** Trailing run of identifier characters ending at `prefix` end. */
function trailingFragment(prefix: string): { fragment: string; start: number } {
  let i = prefix.length;
  while (i > 0 && isIdentChar(prefix[i - 1])) i--;
  return { fragment: prefix.slice(i), start: i };
}

/** Base variable of a `VAR:a:b:` subscript chain ending at the cursor. */
function csvChainBase(prefix: string, fragStart: number): string | null {
  let i = fragStart;
  if (i === 0 || prefix[i - 1] !== ":") return null;
  while (i > 0 && prefix[i - 1] === ":") {
    i--; // consume ':'
    const end = i;
    while (i > 0 && isIdentChar(prefix[i - 1])) i--;
    if (i === end) return null; // empty segment
  }
  let j = i;
  while (j < prefix.length && isIdentChar(prefix[j])) j++;
  const base = prefix.slice(i, j);
  return base.length > 0 ? base : null;
}

/** Classify the completion position from the line text before the cursor. */
export function completionContext(prefix: string): CompletionContext {
  const { fragment, start } = trailingFragment(prefix);

  const base = csvChainBase(prefix, start);
  if (base) return { kind: "csvSub", base, fragment };

  const before = prefix.slice(0, start);
  if (before.trim().length === 0) return { kind: "lineStart", fragment };

  const firstWord = before.trimStart().split(/[\s(]/, 1)[0];
  const upper = normalizeName(firstWord);
  if (CALL_FAMILY.has(upper)) return { kind: "callTarget", fragment };
  if (GOTO_FAMILY.has(upper)) return { kind: "gotoTarget", fragment };
  return { kind: "expr", fragment };
}

/**
 * Completion items for the cursor at `character` on `lineText`. `localNames`
 * are the enclosing function's local variables.
 */
export function computeCompletions(
  lineText: string,
  character: number,
  index: ProjectIndex,
  localNames: Iterable<string>,
): CompletionItem[] {
  const prefix = lineText.slice(0, character);
  const ctx = completionContext(prefix);

  switch (ctx.kind) {
    case "lineStart":
      return COMMANDS.map((c) => item(c.name, CompletionItemKind.Keyword));
    case "callTarget":
      return functionItems(index);
    case "gotoTarget":
      return []; // labels are function-local; handled via document context (M5)
    case "csvSub": {
      const family = index.variableCsv(ctx.base) ?? ctx.base;
      const names = index.csvNames(family);
      if (!names) return [];
      return [...names.entries()].map(([name, def]) =>
        item(name, CompletionItemKind.EnumMember, `${family} = ${def.index}`),
      );
    }
    default:
      return exprItems(index, localNames);
  }
}

function functionItems(index: ProjectIndex): CompletionItem[] {
  const out: CompletionItem[] = [];
  const seen = new Set<string>();
  index.eachFunction((d) => {
    const key = normalizeName(d.name);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(item(d.name, CompletionItemKind.Function));
  });
  return out;
}

function exprItems(index: ProjectIndex, localNames: Iterable<string>): CompletionItem[] {
  const out: CompletionItem[] = [];
  for (const name of localNames) out.push(item(name, CompletionItemKind.Variable));
  for (const v of VARIABLES) out.push(item(v.name, CompletionItemKind.Variable));
  for (const m of METHODS) out.push(item(m.name, CompletionItemKind.Function, `→ ${m.returns}`));
  out.push(...functionItems(index));
  return out;
}

function item(label: string, kind: CompletionItemKind, detail?: string): CompletionItem {
  return { label, kind, detail };
}
