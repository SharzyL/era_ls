import { COMMAND_MAP, EVENT_SET, METHOD_MAP, SYSTEM_FUNC_SET, VARIABLE_MAP } from "../builtins/index.js";
import type { NonLiteralArg, ParsedFile } from "../core/ast.js";
import type { Range } from "../core/diagnostics.js";
import { normalizeName } from "../core/text.js";
import type { NameRow } from "./csv.js";
import { extractCaseDispatch } from "./dispatch.js";

export interface FuncDef {
  name: string;
  file: string;
  nameRange: Range;
  isEvent: boolean;
  isMethod: boolean;
  /** Leading `;` comment-block documentation, if any. */
  doc?: string;
}

export interface DefineDef {
  name: string;
  file: string;
  nameRange: Range;
}

export interface GlobalDef {
  name: string;
  file: string;
  nameRange: Range;
  isStr: boolean;
}

export interface CallSite {
  file: string;
  range: Range;
}

interface OpaqueCall extends CallSite {
  /** This call's non-literal arguments (index + static prefix). */
  args: NonLiteralArg[];
}

export interface CsvNameDef {
  index: number;
  file: string;
  range: Range;
}

interface NestedKey {
  outer: string;
  inner: string;
}

interface FileContribution {
  functions: string[]; // normalized names contributed
  defines: string[];
  globals: string[];
  callTargets: string[]; // normalized call-target names contributed
  csvUses: NestedKey[]; // CSV-constant subscript uses: (family, name)
  caseKeys: NestedKey[]; // SELECTCASE dispatch targets: (function, key)
  callerKeys: NestedKey[]; // dispatch call-site string args: (function, key)
  dynamicPrefixes: string[]; // static prefixes of dynamic CALL/JUMP-FORM targets
  opaqueCallees: string[]; // callees invoked with a non-literal argument (one per site)
  dispatchFuncs: string[]; // functions this file registered a dispatch arg index for
}


/**
 * Workspace-wide symbol index: user functions (cross-file), ERH macros and
 * globals, and CSV name families. Contributions are tracked per file so a
 * single file can be re-indexed incrementally (LSP didChange).
 */
export class ProjectIndex {
  private readonly functions = new Map<string, FuncDef[]>();
  private readonly defines = new Map<string, DefineDef>();
  private readonly globals = new Map<string, GlobalDef>();
  private readonly csvFamilies = new Map<string, Map<string, CsvNameDef>>();
  private readonly callSites = new Map<string, CallSite[]>();
  // family (upper) -> name (upper) -> subscript use sites, project-wide.
  private readonly csvUses = new Map<string, Map<string, CallSite[]>>();
  // function (upper) -> dispatch key -> CASE "key" locations, project-wide.
  private readonly caseDispatch = new Map<string, Map<string, CallSite[]>>();
  // function (upper) -> dispatch key -> caller string-arg locations.
  private readonly dispatchCallers = new Map<string, Map<string, CallSite[]>>();
  // Static prefixes of dynamic CALL/JUMP-FORM targets -> refcount (for family
  // reachability: `TRYCALLFORM COM_ABLE{n}` makes every @COM_ABLE* reachable).
  private readonly dynamicPrefixes = new Map<string, number>();
  // Function (upper) -> call sites passing a non-literal argument, with the
  // positions that are non-literal (so a dispatcher's own arg slot is checked,
  // not every argument).
  private readonly opaqueCalls = new Map<string, OpaqueCall[]>();
  // Dispatcher function (upper) -> the argument index its SELECTCASE dispatches on.
  private readonly dispatchArgIndex = new Map<string, number>();
  private readonly contributions = new Map<string, FileContribution>();

  addFile(path: string, _kind: "erb" | "erh", parsed: ParsedFile): void {
    this.removeFile(path);
    const contrib: FileContribution = {
      functions: [],
      defines: [],
      globals: [],
      callTargets: [],
      csvUses: [],
      caseKeys: [],
      callerKeys: [],
      dynamicPrefixes: [],
      opaqueCallees: [],
      dispatchFuncs: [],
    };

    for (const fn of parsed.functions) {
      const key = normalizeName(fn.name);
      const def: FuncDef = {
        name: fn.name,
        file: path,
        nameRange: fn.nameRange,
        isEvent: EVENT_SET.has(key),
        isMethod: fn.attrs.isMethod,
        doc: fn.doc,
      };
      pushToMap(this.functions, key, def);
      contrib.functions.push(key);

      for (const call of fn.calls) {
        if (call.dynamic) continue;
        const ckey = normalizeName(call.name);
        pushToMap(this.callSites, ckey, { file: path, range: call.nameRange });
        contrib.callTargets.push(ckey);

        // Dispatch call sites: a literal string arg maps to a callee's CASE.
        for (const s of call.stringArgs) {
          pushNested(this.dispatchCallers, ckey, s.value, { file: path, range: s.range });
          contrib.callerKeys.push({ outer: ckey, inner: s.value });
        }
        // A caller passing a non-literal arg may make the callee's dispatch key
        // unenumerable — but only if the non-literal is the dispatched position.
        // Record which positions are non-literal so that is checked precisely.
        if (call.nonLiteralArgs.length > 0) {
          pushToMap(this.opaqueCalls, ckey, { file: path, range: call.nameRange, args: call.nonLiteralArgs });
          contrib.opaqueCallees.push(ckey);
        }
      }

      // Dynamic CALL/JUMP-FORM prefixes: mark reachable callee families.
      for (const prefix of fn.dynamicCallPrefixes) {
        const pkey = normalizeName(prefix);
        incCount(this.dynamicPrefixes, pkey);
        contrib.dynamicPrefixes.push(pkey);
      }

      // CSV-constant subscript uses: a bare-identifier subscript of a variable
      // with a CSV family that is not a local or another builtin variable
      // (those are index expressions, not constant names).
      for (const ref of fn.varRefs) {
        const family = this.variableCsv(ref.name);
        if (!family) continue;
        const famKey = normalizeName(family);
        for (const sub of ref.subs) {
          if (sub.kind !== "var" || sub.subs.length !== 0) continue;
          const nameKey = normalizeName(sub.name);
          if (fn.locals.has(nameKey) || VARIABLE_MAP.has(nameKey)) continue;
          pushNested(this.csvUses, famKey, nameKey, { file: path, range: sub.nameRange });
          contrib.csvUses.push({ outer: famKey, inner: nameKey });
        }
      }

      // SELECTCASE-on-argument dispatch: each CASE "key" is a jump target, and
      // the dispatched argument index gates the opaque-caller check.
      const funcKey = normalizeName(fn.name);
      for (const entry of extractCaseDispatch(fn)) {
        pushNested(this.caseDispatch, funcKey, entry.key, { file: path, range: entry.keyRange });
        contrib.caseKeys.push({ outer: funcKey, inner: entry.key });
        if (!this.dispatchArgIndex.has(funcKey)) {
          this.dispatchArgIndex.set(funcKey, entry.argIndex);
          contrib.dispatchFuncs.push(funcKey);
        }
      }
    }
    for (const d of parsed.defines) {
      const key = normalizeName(d.name);
      this.defines.set(key, { name: d.name, file: path, nameRange: d.nameRange });
      contrib.defines.push(key);
    }
    for (const g of parsed.globals) {
      const key = normalizeName(g.name);
      this.globals.set(key, { name: g.name, file: path, nameRange: g.nameRange, isStr: g.isStr });
      contrib.globals.push(key);
    }
    this.contributions.set(path, contrib);
  }

  removeFile(path: string): void {
    const contrib = this.contributions.get(path);
    if (!contrib) return;
    for (const key of contrib.functions) {
      const defs = this.functions.get(key);
      if (!defs) continue;
      const kept = defs.filter((d) => d.file !== path);
      if (kept.length === 0) this.functions.delete(key);
      else this.functions.set(key, kept);
    }
    for (const key of contrib.defines) {
      if (this.defines.get(key)?.file === path) this.defines.delete(key);
    }
    for (const key of contrib.globals) {
      if (this.globals.get(key)?.file === path) this.globals.delete(key);
    }
    for (const key of new Set(contrib.callTargets)) {
      const sites = this.callSites.get(key);
      if (!sites) continue;
      const kept = sites.filter((s) => s.file !== path);
      if (kept.length === 0) this.callSites.delete(key);
      else this.callSites.set(key, kept);
    }
    removeNested(this.csvUses, contrib.csvUses, path);
    removeNested(this.caseDispatch, contrib.caseKeys, path);
    removeNested(this.dispatchCallers, contrib.callerKeys, path);
    for (const p of contrib.dynamicPrefixes) decCount(this.dynamicPrefixes, p);
    for (const key of new Set(contrib.opaqueCallees)) {
      const sites = this.opaqueCalls.get(key);
      if (!sites) continue;
      const kept = sites.filter((s) => s.file !== path);
      if (kept.length === 0) this.opaqueCalls.delete(key);
      else this.opaqueCalls.set(key, kept);
    }
    for (const f of contrib.dispatchFuncs) this.dispatchArgIndex.delete(f);
    this.contributions.delete(path);
  }

  /**
   * `path` is the CSV file path (e.g. ".../CSV/CFLAG.csv"); the family key is
   * its basename uppercased ("CFLAG"). The path/range are kept per name so a
   * subscript can jump into the CSV file.
   */
  addCsv(path: string, rows: NameRow[]): void {
    const base = path.replace(/^.*[\\/]/, "").replace(/\.csv$/i, "");
    const key = normalizeName(base);
    const map = new Map<string, CsvNameDef>();
    for (const row of rows) {
      map.set(normalizeName(row.name), { index: row.index, file: path, range: row.range });
    }
    this.csvFamilies.set(key, map);
  }

  // --- user symbol queries ---
  hasFunction(name: string): boolean {
    return this.functions.has(normalizeName(name));
  }
  functionDefs(name: string): FuncDef[] {
    return this.functions.get(normalizeName(name)) ?? [];
  }
  allFunctions(): IterableIterator<FuncDef[]> {
    return this.functions.values();
  }
  hasDefine(name: string): boolean {
    return this.defines.has(normalizeName(name));
  }
  defineDef(name: string): DefineDef | undefined {
    return this.defines.get(normalizeName(name));
  }
  hasGlobal(name: string): boolean {
    return this.globals.has(normalizeName(name));
  }
  globalDef(name: string): GlobalDef | undefined {
    return this.globals.get(normalizeName(name));
  }
  /** All indexed function definitions (for workspace symbol search). */
  eachFunction(fn: (def: FuncDef) => void): void {
    for (const defs of this.functions.values()) for (const d of defs) fn(d);
  }
  /** All call sites targeting a function name (for references/rename). */
  referencesTo(name: string): CallSite[] {
    return this.callSites.get(normalizeName(name)) ?? [];
  }
  /** All subscript use sites of a CSV constant (for references/rename). */
  csvConstantUses(family: string, name: string): CallSite[] {
    return this.csvUses.get(normalizeName(family))?.get(normalizeName(name)) ?? [];
  }
  /** `CASE "key"` sites in a function that dispatches on an argument. */
  caseTargets(func: string, key: string): CallSite[] {
    return this.caseDispatch.get(normalizeName(func))?.get(key) ?? [];
  }
  /** Call sites passing `key` as a literal string argument to `func`. */
  dispatchCallerSites(func: string, key: string): CallSite[] {
    return this.dispatchCallers.get(normalizeName(func))?.get(key) ?? [];
  }
  /**
   * Whether `name` could be invoked through a dynamic CALL/JUMP-FORM target,
   * i.e. some `TRYCALLFORM PREFIX{…}` whose prefix begins its name. Prefixes
   * shorter than two characters are ignored to avoid matching everything.
   */
  isDynamicallyReachable(name: string): boolean {
    const key = normalizeName(name);
    for (const prefix of this.dynamicPrefixes.keys()) {
      if (prefix.length >= 2 && key.startsWith(prefix)) return true;
    }
    return false;
  }
  /**
   * Whether any caller could dispatch to `key` through a non-literal value in
   * the argument `func` dispatches on — so renaming that `CASE` is unsafe. A
   * bare variable (unknown value) could be anything; a FORM string can only
   * produce keys sharing its static prefix, so it blocks only those.
   */
  hasOpaqueCaller(func: string, key: string): boolean {
    return this.opaqueDispatchCalls(func, key).length > 0;
  }
  /** Call sites that could dispatch to `key` via a non-literal dispatched arg. */
  opaqueCallSites(func: string, key: string): CallSite[] {
    return this.opaqueDispatchCalls(func, key).map((c) => ({ file: c.file, range: c.range }));
  }
  private opaqueDispatchCalls(func: string, key: string): OpaqueCall[] {
    const fkey = normalizeName(func);
    const p = this.dispatchArgIndex.get(fkey) ?? 0;
    return (this.opaqueCalls.get(fkey) ?? []).filter((c) => {
      const a = c.args.find((x) => x.index === p);
      // Non-literal at the dispatched position, and able to produce `key`:
      // an unknown value (null prefix) could; a FORM string only if `key`
      // starts with its static prefix.
      return a !== undefined && (a.prefix === null || key.startsWith(a.prefix));
    });
  }
  csvNames(csvBase: string): ReadonlyMap<string, CsvNameDef> | undefined {
    return this.csvFamilies.get(normalizeName(csvBase));
  }
  csvHasName(csvBase: string, name: string): boolean {
    return this.csvFamilies.get(normalizeName(csvBase))?.has(normalizeName(name)) ?? false;
  }
  /** The definition (file + range + index) of a CSV constant name, if known. */
  csvNameDef(csvBase: string, name: string): CsvNameDef | undefined {
    return this.csvFamilies.get(normalizeName(csvBase))?.get(normalizeName(name));
  }

  // --- builtin queries (thin wrappers so callers use one resolver) ---
  isBuiltinCommand(name: string): boolean {
    return COMMAND_MAP.has(normalizeName(name));
  }
  isBuiltinMethod(name: string): boolean {
    return METHOD_MAP.has(normalizeName(name));
  }
  isBuiltinVariable(name: string): boolean {
    return VARIABLE_MAP.has(normalizeName(name));
  }
  isEventName(name: string): boolean {
    return EVENT_SET.has(normalizeName(name));
  }
  isSystemName(name: string): boolean {
    return SYSTEM_FUNC_SET.has(normalizeName(name));
  }
  /** CSV family a builtin variable's subscript names come from, if any. */
  variableCsv(name: string): string | undefined {
    return VARIABLE_MAP.get(normalizeName(name))?.csv;
  }
}

function pushToMap<T>(map: Map<string, T[]>, key: string, value: T): void {
  const arr = map.get(key);
  if (arr) arr.push(value);
  else map.set(key, [value]);
}

/** Increment a refcount map entry. */
function incCount(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

/** Decrement a refcount map entry, deleting it at zero. */
function decCount(map: Map<string, number>, key: string): void {
  const n = (map.get(key) ?? 0) - 1;
  if (n > 0) map.set(key, n);
  else map.delete(key);
}

/** Push a site into a two-level `outer -> inner -> sites` index. */
function pushNested(map: Map<string, Map<string, CallSite[]>>, outer: string, inner: string, site: CallSite): void {
  let m = map.get(outer);
  if (!m) {
    m = new Map();
    map.set(outer, m);
  }
  pushToMap(m, inner, site);
}

/** Drop a file's contributed sites from a two-level index. */
function removeNested(map: Map<string, Map<string, CallSite[]>>, keys: NestedKey[], path: string): void {
  const seen = new Set<string>();
  for (const { outer, inner } of keys) {
    const dedup = `${outer}\t${inner}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    const m = map.get(outer);
    const sites = m?.get(inner);
    if (!m || !sites) continue;
    const kept = sites.filter((s) => s.file !== path);
    if (kept.length === 0) m.delete(inner);
    else m.set(inner, kept);
    if (m.size === 0) map.delete(outer);
  }
}
