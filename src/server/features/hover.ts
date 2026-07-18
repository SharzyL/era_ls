import { METHOD_MAP, VARIABLE_MAP } from "../../builtins/index.js";
import { BUILTIN_DOCS } from "../../builtins/docs.js";
import type { ArgKind, CommandDef } from "../../builtins/types.js";
import type { FuncSym, ParsedFile } from "../../core/ast.js";
import type { Position, Range } from "../../core/diagnostics.js";
import { normalizeName, rangeContains } from "../../core/text.js";
import type { ProjectIndex } from "../../project/index.js";

export interface HoverResult {
  markdown: string;
  range: Range;
}

/** Markdown hover describing the symbol under `pos`, or null. */
export function findHover(parsed: ParsedFile, index: ProjectIndex, pos: Position): HoverResult | null {
  for (const fn of parsed.functions) {
    for (const call of fn.calls) {
      if (call.dynamic || !rangeContains(call.nameRange, pos)) continue;
      return { markdown: callMarkdown(call.name, call.via, index), range: call.nameRange };
    }
    for (const ref of fn.varRefs) {
      for (const sub of ref.subs) {
        if (sub.kind === "var" && sub.subs.length === 0 && rangeContains(sub.nameRange, pos)) {
          // A subscript is a variable used as an index, or a CSV constant.
          const asVar = variableMarkdown(sub.name, fn, index);
          if (asVar) return { markdown: asVar, range: sub.nameRange };
          const csv = subscriptMarkdown(ref.name, sub.name, index);
          if (csv) return { markdown: csv, range: sub.nameRange };
        }
      }
      if (rangeContains(ref.nameRange, pos)) {
        const md = variableMarkdown(ref.name, fn, index);
        if (md) return { markdown: md, range: ref.nameRange };
      }
    }
    for (const node of fn.body) {
      if (node.kind === "stmt" && rangeContains(node.nameRange, pos)) {
        return { markdown: commandMarkdown(node.command), range: node.nameRange };
      }
    }
    // Declaration sites: function parameters and #DIM/VARI local names.
    for (const p of fn.decl.params) {
      if (rangeContains(p.target.nameRange, pos)) {
        const m = variableMarkdown(p.target.name, fn, index);
        if (m) return { markdown: m, range: p.target.nameRange };
      }
    }
    for (const local of fn.locals.values()) {
      if (rangeContains(local.nameRange, pos)) {
        const m = variableMarkdown(local.name, fn, index);
        if (m) return { markdown: m, range: local.nameRange };
      }
    }
    if (rangeContains(fn.nameRange, pos)) {
      return { markdown: userFuncMarkdown(fn), range: fn.nameRange };
    }
  }
  return null;
}

function code(s: string): string {
  return `\`\`\`era\n${s}\n\`\`\``;
}

/** Sections joined by blank lines, dropping empties. */
function md(...parts: (string | null | undefined)[]): string {
  return parts.filter((p) => p != null && p !== "").join("\n\n");
}

/** Render a function's doc comment as a section, preserving its line breaks. */
function docSection(doc: string | undefined): string | null {
  return doc ? doc.split("\n").join("  \n") : null;
}

function baseName(file: string): string {
  return file.replace(/^.*[\\/]/, "");
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** A readable placeholder for a command's argument in the signature line. */
const ARG_SIGNATURE: Record<ArgKind, string> = {
  void: "",
  intExpr: " <number>",
  strExpr: " <string>",
  expr: " <expr>",
  raw: " <text>",
  keyword: " <keyword>",
  form: " <formatted string>",
  exprList: " <values…>",
  formList: " <strings…>",
  call: " <function>[, <args…>]",
  callform: " <function-form>[, <args…>]",
  var: " <variable>",
  forNext: " <counter>, <start>, <end>[, <step>]",
  case: " <case conditions>",
  method: " …",
  special: " …",
};

/** Behaviour derived from a command's flags (no curated doc needed). */
function behaviourFromFlags(cmd: CommandDef): string | null {
  const f = new Set(cmd.flags ?? []);
  if (f.has("IS_PRINT")) {
    const what =
      cmd.arg === "form" || cmd.arg === "formList"
        ? "Prints a formatted string"
        : cmd.arg === "raw"
          ? "Prints text"
          : cmd.arg === "void"
            ? "Prints"
            : "Prints a value";
    const extra: string[] = [];
    if (f.has("PRINT_NEWLINE")) extra.push("appends a newline");
    if (f.has("PRINT_WAITINPUT")) extra.push("then waits for a keypress");
    if (f.has("PRINT_SINGLE")) extra.push("clears the line first");
    return extra.length ? `${what}, ${extra.join(", ")}.` : `${what}.`;
  }
  if (f.has("IS_INPUT")) return "Reads input from the user.";
  if (f.has("IS_JUMP")) return "Transfers control to another function (does not return).";
  if (f.has("FLOW_CONTROL")) return "Control-flow statement.";
  if (f.has("IS_PRINTDATA")) return "Prints one of several data lines.";
  return null;
}

function commandMarkdown(cmd: CommandDef): string {
  const doc = BUILTIN_DOCS[normalizeName(cmd.name)] ?? behaviourFromFlags(cmd);
  const tag = new Set(cmd.flags ?? []).has("EXTENDED") ? "builtin command _(Emuera extension)_" : "builtin command";
  return md(code(`${cmd.name}${ARG_SIGNATURE[cmd.arg]}`), doc, `_${tag}_`);
}

// ---------------------------------------------------------------------------
// Calls (user functions + expression builtins)
// ---------------------------------------------------------------------------

function callMarkdown(name: string, via: string, index: ProjectIndex): string {
  const key = normalizeName(name);
  const method = METHOD_MAP.get(key);
  if (via === "expr" && method) {
    const min = method.minArgs ?? 0;
    const max = method.maxArgs ?? min;
    const args = method.variadic
      ? `${min}+ args`
      : min === max
        ? `${min} arg${min === 1 ? "" : "s"}`
        : `${min}–${max} args`;
    return md(code(`${method.name}(${args}) → ${method.returns}`), BUILTIN_DOCS[key], "_builtin function_");
  }

  const defs = index.functionDefs(key);
  if (defs.length > 0) {
    const d = defs[0];
    const tags = [d.isEvent ? "event" : null, d.isMethod ? "#FUNCTION" : null].filter(Boolean).join(", ");
    const where =
      defs.length > 1
        ? `defined in ${defs.length} places (e.g. ${baseName(d.file)})`
        : `defined in ${baseName(d.file)}`;
    const doc = defs.map((x) => x.doc).find(Boolean);
    return md(code(`@${d.name}`), docSection(doc), `user function${tags ? ` (${tags})` : ""} — ${where}`);
  }
  if (index.isEventName(key) || index.isSystemName(key)) {
    return md(code(`@${name}`), BUILTIN_DOCS[key], "_system function_");
  }
  return md(code(`@${name}`), "_function is not defined_");
}

// ---------------------------------------------------------------------------
// Variables
// ---------------------------------------------------------------------------

function variableMarkdown(name: string, fn: FuncSym, index: ProjectIndex): string | null {
  const key = normalizeName(name);

  const local = fn.locals.get(key);
  if (local) {
    const kw = local.keywords.length ? ` — ${local.keywords.map((k) => k.toLowerCase()).join(", ")}` : "";
    return md(code(name), `local ${local.isStr ? "string" : "integer"} variable${kw}`);
  }

  const v = VARIABLE_MAP.get(key);
  if (v) {
    const parts = [v.type === "str" ? "string" : "integer"];
    if (v.chara) parts.push("per-character");
    if (v.dims) parts.push(`${v.dims}-D array`);
    if (v.csv) parts.push(`indices named in ${v.csv}.csv`);
    return md(code(name), BUILTIN_DOCS[key], `builtin variable — ${parts.join(", ")}`);
  }

  const def = index.defineDef(name);
  if (def) return md(code(`#DEFINE ${def.name}`), `macro constant — defined in ${baseName(def.file)}`);

  const g = index.globalDef(name);
  if (g) return md(code(name), `global ${g.isStr ? "string" : "integer"} variable — defined in ${baseName(g.file)}`);

  return null;
}

function subscriptMarkdown(base: string, sub: string, index: ProjectIndex): string | null {
  const family = index.variableCsv(base);
  if (!family) return null;
  const def = index.csvNameDef(family, sub);
  if (!def) return null;
  const v = VARIABLE_MAP.get(normalizeName(base));
  const scope = v?.chara ? "per-character " : "";
  return md(code(`${base}:${sub} = ${def.index}`), `${scope}constant from ${family}.csv (index ${def.index})`);
}

// ---------------------------------------------------------------------------
// User function declaration site
// ---------------------------------------------------------------------------

function userFuncMarkdown(fn: FuncSym): string {
  const params = fn.decl.params.map((p) => p.target.name).join(", ");
  const sig = params ? `@${fn.name}, ${params}` : `@${fn.name}`;
  const tags = [
    fn.attrs.isMethod ? (fn.attrs.methodType === "str" ? "#FUNCTIONS (returns string)" : "#FUNCTION (returns integer)") : null,
    fn.attrs.isPri ? "#PRI" : null,
    fn.attrs.isLater ? "#LATER" : null,
    fn.attrs.isSingle ? "#SINGLE" : null,
    fn.attrs.isOnly ? "#ONLY" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const locals = fn.locals.size ? `${fn.locals.size} local variable(s)` : null;
  return md(code(sig), docSection(fn.doc), tags ? `user function — ${tags}` : "user function", locals);
}
