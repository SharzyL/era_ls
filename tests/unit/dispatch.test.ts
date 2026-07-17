import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/core/parse.js";
import { extractCaseDispatch } from "../../src/project/dispatch.js";
import { ProjectIndex } from "../../src/project/index.js";
import { findDefinition } from "../../src/server/features/definition.js";
import { findReferences } from "../../src/server/features/references.js";

const erb = (l: string[]) => l.join("\r\n");
const keys = (src: string) => extractCaseDispatch(parseSource(src).functions[0]).map((e) => e.key);

function indexOf(files: { path: string; text: string }[]) {
  const idx = new ProjectIndex();
  const parsed = new Map<string, ReturnType<typeof parseSource>>();
  for (const f of files) {
    const p = parseSource(f.text);
    parsed.set(f.path, p);
    idx.addFile(f.path, "erb", p);
  }
  return { idx, parsed };
}

describe("extractCaseDispatch", () => {
  it("collects string CASE keys of a SELECTCASE on an argument", () => {
    expect(keys(erb(["@COND(ARGS, ARG)", "SELECTCASE ARGS", 'CASE "昼"', "RETURNF 1", 'CASE "夜"', "ENDSELECT"]))).toEqual(["昼", "夜"]);
  });

  it("handles multiple keys per CASE", () => {
    expect(keys(erb(["@F", "SELECTCASE ARGS", 'CASE "a", "b", "c"', "ENDSELECT"]))).toEqual(["a", "b", "c"]);
  });

  it("supports ARGS:n and named-parameter dispatch", () => {
    expect(keys(erb(["@F, ARGS", "SELECTCASE ARGS:0", 'CASE "k"', "ENDSELECT"]))).toEqual(["k"]);
  });

  it("ignores SELECTCASE that is not on an argument", () => {
    expect(keys(erb(["@F", "SELECTCASE FLAG:5", 'CASE "x"', "ENDSELECT"]))).toEqual([]);
  });

  it("ignores non-string CASE keys", () => {
    expect(keys(erb(["@F", "SELECTCASE ARG", "CASE 1", "CASE 2", "ENDSELECT"]))).toEqual([]);
  });

  it("attributes CASE keys to the correct SELECTCASE when nested", () => {
    expect(keys(erb(["@F", "SELECTCASE FLAG:0", "CASE 1", "SELECTCASE ARGS", 'CASE "inner"', "ENDSELECT", "ENDSELECT"]))).toEqual(["inner"]);
  });
});

const lib = { path: "lib.ERB", text: erb(["@COND(ARGS, ARG)", "SELECTCASE ARGS", 'CASE "昼"', "RETURNF 1", 'CASE "夜"', "ENDSELECT"]) };

describe("findDefinition: call string arg -> CASE branch", () => {
  it("jumps from a statement CALL argument", () => {
    const { idx, parsed } = indexOf([{ path: "a.ERB", text: erb(["@MAIN", 'CALL COND, "昼"']) }, lib]);
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 1, character: 12 }, { path: "a.ERB" });
    expect(defs).toHaveLength(1);
    expect(defs[0].file).toBe("lib.ERB");
    expect(defs[0].range.start.line).toBe(2); // CASE "昼"
  });

  it("jumps from an expression funcall argument", () => {
    const { idx, parsed } = indexOf([{ path: "a.ERB", text: erb(["@MAIN", 'X = COND("夜")']) }, lib]);
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 1, character: 10 }, { path: "a.ERB" });
    expect(defs[0]?.range.start.line).toBe(4); // CASE "夜"
  });

  it("jumps from a funcall argument inside a FORM string", () => {
    const { idx, parsed } = indexOf([{ path: "a.ERB", text: erb(["@MAIN", 'PRINTFORM %COND("昼")%']) }, lib]);
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 1, character: 17 }, { path: "a.ERB" });
    expect(defs[0]?.file).toBe("lib.ERB");
    expect(defs[0]?.range.start.line).toBe(2);
  });

  it("returns nothing for a string that is not a dispatch key", () => {
    const { idx, parsed } = indexOf([{ path: "a.ERB", text: erb(["@MAIN", 'CALL COND, "朝"']) }, lib]);
    expect(findDefinition(parsed.get("a.ERB")!, idx, { line: 1, character: 12 }, { path: "a.ERB" })).toEqual([]);
  });
});

describe("findReferences: CASE key -> all callers", () => {
  it("finds every caller passing that string across files", () => {
    const { idx, parsed } = indexOf([lib, { path: "a.ERB", text: erb(["@MAIN", 'CALL COND, "昼"', 'X = COND("昼")', 'Y = COND("夜")']) }]);
    // cursor on the CASE "昼" key (lib line 2, the string starts at col 5)
    const refs = findReferences(parsed.get("lib.ERB")!, idx, { line: 2, character: 6 }, { path: "lib.ERB" }, false);
    expect(refs).toHaveLength(2); // the two "昼" call sites, not the "夜" one
    expect(refs.every((r) => r.file === "a.ERB")).toBe(true);
  });
});
