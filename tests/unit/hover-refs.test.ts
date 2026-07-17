import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/core/parse.js";
import { findHover } from "../../src/server/features/hover.js";
import { findReferences } from "../../src/server/features/references.js";
import { parseNameCsv } from "../../src/project/csv.js";
import { ProjectIndex } from "../../src/project/index.js";

const erb = (lines: string[]) => lines.join("\r\n");

function build(files: { path: string; text: string }[], csvs: Record<string, string> = {}) {
  const index = new ProjectIndex();
  const parsed = new Map<string, ReturnType<typeof parseSource>>();
  for (const f of files) {
    const p = parseSource(f.text);
    parsed.set(f.path, p);
    index.addFile(f.path, "erb", p);
  }
  for (const [b, t] of Object.entries(csvs)) index.addCsv(`${b}.csv`, parseNameCsv(t));
  return { index, parsed };
}

describe("findHover", () => {
  it("describes a builtin command", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "PRINTL hi"]) }]);
    const h = findHover(parsed.get("a.ERB")!, index, { line: 1, character: 2 });
    expect(h?.markdown).toContain("builtin command");
  });

  it("derives PRINT-family behaviour from flags", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "PRINTFORMW hi"]) }]);
    const h = findHover(parsed.get("a.ERB")!, index, { line: 1, character: 3 });
    expect(h?.markdown).toContain("formatted string");
    expect(h?.markdown).toContain("newline");
    expect(h?.markdown).toContain("waits for a keypress");
  });

  it("describes a builtin method call", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "X = RAND(5)"]) }]);
    const h = findHover(parsed.get("a.ERB")!, index, { line: 1, character: 5 });
    expect(h?.markdown).toContain("RAND");
    expect(h?.markdown).toContain("→ int");
  });

  it("describes a builtin variable with its CSV source", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "X = CFLAG:0"]) }]);
    const h = findHover(parsed.get("a.ERB")!, index, { line: 1, character: 5 });
    expect(h?.markdown).toContain("character");
    expect(h?.markdown).toContain("CFLAG.csv");
  });

  it("describes a CSV subscript constant with its index", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "X = CFLAG:優先順位"]) }], { CFLAG: "0,優先順位\r\n" });
    const h = findHover(parsed.get("a.ERB")!, index, { line: 1, character: 12 });
    expect(h?.markdown).toContain("= 0");
    expect(h?.markdown).toContain("from CFLAG.csv");
  });

  it("hovers a local variable used as a subscript index", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "#DIM LCOUNT", "X = TALENT:LCOUNT:0"]) }]);
    const h = findHover(parsed.get("a.ERB")!, index, { line: 2, character: 12 });
    expect(h?.markdown).toContain("local");
  });

  it("describes a user function at a CALL site", () => {
    const { index, parsed } = build([
      { path: "a.ERB", text: erb(["@F", "CALL HELPER, 1"]) },
      { path: "b.ERB", text: erb(["@HELPER, ARG", "RETURN 0"]) },
    ]);
    const h = findHover(parsed.get("a.ERB")!, index, { line: 1, character: 8 });
    expect(h?.markdown).toContain("user function");
  });

  it("returns null on whitespace", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "X = 1"]) }]);
    expect(findHover(parsed.get("a.ERB")!, index, { line: 1, character: 3 })).toBeNull();
  });
});

describe("findReferences", () => {
  it("finds all call sites of a function across files", () => {
    const { index, parsed } = build([
      { path: "a.ERB", text: erb(["@HELPER", "RETURN 0"]) },
      { path: "b.ERB", text: erb(["@X", "CALL HELPER", "CALL HELPER"]) },
    ]);
    // cursor on the declaration name in a.ERB
    const refs = findReferences(parsed.get("a.ERB")!, index, { line: 0, character: 3 }, { path: "a.ERB" }, false);
    expect(refs).toHaveLength(2);
    expect(refs.every((r) => r.file === "b.ERB")).toBe(true);
  });

  it("includes the declaration when requested", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@HELPER", "RETURN 0"]) }, { path: "b.ERB", text: erb(["@X", "CALL HELPER"]) }]);
    const withDecl = findReferences(parsed.get("a.ERB")!, index, { line: 0, character: 3 }, { path: "a.ERB" }, true);
    expect(withDecl).toHaveLength(2); // 1 call + 1 declaration
  });

  it("finds GOTO references to a label within a function", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "$TOP", "GOTO TOP", "GOTO TOP"]) }]);
    // cursor on the $TOP declaration
    const refs = findReferences(parsed.get("a.ERB")!, index, { line: 1, character: 1 }, { path: "a.ERB" }, false);
    expect(refs).toHaveLength(2);
    expect(refs.every((r) => r.range.start.line >= 2)).toBe(true);
  });
});
