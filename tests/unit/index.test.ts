import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/core/parse.js";
import { parseNameCsv } from "../../src/project/csv.js";
import { ProjectIndex } from "../../src/project/index.js";

const erb = (lines: string[]) => lines.join("\r\n");

function build(files: { path: string; kind?: "erb" | "erh"; text: string }[], csvs: Record<string, string> = {}) {
  const idx = new ProjectIndex();
  for (const f of files) {
    const kind = f.kind ?? "erb";
    idx.addFile(f.path, kind, parseSource(f.text, { kind }));
  }
  for (const [base, text] of Object.entries(csvs)) idx.addCsv(`${base}.csv`, parseNameCsv(text));
  return idx;
}

describe("ProjectIndex", () => {
  it("indexes functions across files (case-insensitive)", () => {
    const idx = build([
      { path: "a.ERB", text: erb(["@FOO", "RETURN 0"]) },
      { path: "b.ERB", text: erb(["@Bar", "CALL foo"]) },
    ]);
    expect(idx.hasFunction("FOO")).toBe(true);
    expect(idx.hasFunction("foo")).toBe(true); // normalized
    expect(idx.hasFunction("BAR")).toBe(true);
    expect(idx.hasFunction("NOPE")).toBe(false);
    expect(idx.functionDefs("FOO")).toHaveLength(1);
  });

  it("records multiple definitions of the same name", () => {
    const idx = build([
      { path: "a.ERB", text: erb(["@EVENTTRAIN", "#PRI", "RETURN 0"]) },
      { path: "b.ERB", text: erb(["@EVENTTRAIN", "#LATER", "RETURN 0"]) },
    ]);
    const defs = idx.functionDefs("EVENTTRAIN");
    expect(defs).toHaveLength(2);
    expect(defs.every((d) => d.isEvent)).toBe(true);
  });

  it("aggregates ERH #DEFINE macros and #DIM globals", () => {
    const idx = build([{ path: "h.ERH", kind: "erh", text: erb(["#DEFINE MAXLV 99", "#DIM GLOBAL_X, 10"]) }]);
    expect(idx.hasDefine("MAXLV")).toBe(true);
    expect(idx.hasGlobal("GLOBAL_X")).toBe(true);
    expect(idx.hasDefine("maxlv")).toBe(true);
  });

  it("stores CSV name families for subscript validation", () => {
    const idx = build([], { CFLAG: "0,優先順位\r\n1,技巧\r\n" });
    expect(idx.csvHasName("CFLAG", "優先順位")).toBe(true);
    expect(idx.csvHasName("CFLAG", "技巧")).toBe(true);
    expect(idx.csvHasName("CFLAG", "存在しない")).toBe(false);
    expect(idx.csvNames("CFLAG")?.size).toBe(2);
    expect(idx.csvNames("NOSUCH")).toBeUndefined();
  });

  it("indexes call sites for references (across files, incremental)", () => {
    const idx = build([
      { path: "a.ERB", text: erb(["@FOO", "RETURN 0"]) },
      { path: "b.ERB", text: erb(["@BAR", "CALL FOO", "CALL FOO"]) },
      { path: "c.ERB", text: erb(["@BAZ", "TRYCALL foo"]) },
    ]);
    expect(idx.referencesTo("FOO")).toHaveLength(3);
    expect(idx.referencesTo("FOO").filter((s) => s.file === "b.ERB")).toHaveLength(2);
    idx.removeFile("b.ERB");
    expect(idx.referencesTo("FOO")).toHaveLength(1);
    expect(idx.referencesTo("FOO")[0].file).toBe("c.ERB");
  });

  it("indexes CSV-constant subscript uses (family-scoped, incremental)", () => {
    const idx = build(
      [
        { path: "a.ERB", text: erb(["@F", "#DIM LCOUNT", "X = CFLAG:優先順位", "Y = CFLAG:LCOUNT"]) },
        { path: "b.ERB", text: erb(["@G", "Z = CFLAG:優先順位"]) },
      ],
      { CFLAG: "0,優先順位\r\n" },
    );
    // 優先順位 recorded in both files; LCOUNT is an index expr (not recorded)
    expect(idx.csvConstantUses("CFLAG", "優先順位")).toHaveLength(2);
    expect(idx.csvConstantUses("CFLAG", "LCOUNT")).toHaveLength(0);
    expect(idx.csvConstantUses("TALENT", "優先順位")).toHaveLength(0); // family-scoped
    idx.removeFile("b.ERB");
    expect(idx.csvConstantUses("CFLAG", "優先順位")).toHaveLength(1);
  });

  it("supports removing a file's contribution (incremental)", () => {
    const idx = build([
      { path: "a.ERB", text: erb(["@FOO", "RETURN 0"]) },
      { path: "b.ERB", text: erb(["@FOO", "RETURN 0"]) },
    ]);
    expect(idx.functionDefs("FOO")).toHaveLength(2);
    idx.removeFile("b.ERB");
    expect(idx.functionDefs("FOO")).toHaveLength(1);
    expect(idx.functionDefs("FOO")[0].file).toBe("a.ERB");
  });
});
