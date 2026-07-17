import { SymbolKind } from "vscode-languageserver-types";
import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/core/parse.js";
import { findDefinition } from "../../src/server/features/definition.js";
import { documentSymbols, workspaceSymbols } from "../../src/server/features/symbols.js";
import { parseNameCsv } from "../../src/project/csv.js";
import { ProjectIndex } from "../../src/project/index.js";

const erb = (lines: string[]) => lines.join("\r\n");

describe("documentSymbols", () => {
  it("returns functions with labels as children", () => {
    const parsed = parseSource(erb(["@MAIN", "$TOP", "GOTO TOP", "@CALC, ARG", "#FUNCTION", "RETURNF 1"]));
    const syms = documentSymbols(parsed);
    expect(syms.map((s) => s.name)).toEqual(["MAIN", "CALC"]);
    expect(syms[0].kind).toBe(SymbolKind.Function);
    expect(syms[0].children?.map((c) => c.name)).toEqual(["$TOP"]);
    // selection range points at the declaration name
    expect(syms[1].selectionRange.start.line).toBe(3);
  });

  it("includes ERH defines and globals", () => {
    const parsed = parseSource(erb(["#DEFINE MAXLV 99", "#DIM GLOBAL_X, 10"]), { kind: "erh" });
    const syms = documentSymbols(parsed);
    const byName = new Map(syms.map((s) => [s.name, s.kind]));
    expect(byName.get("MAXLV")).toBe(SymbolKind.Constant);
    expect(byName.get("GLOBAL_X")).toBe(SymbolKind.Variable);
  });
});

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

describe("findDefinition", () => {
  it("jumps from a CALL site to the function definition in another file", () => {
    const { idx, parsed } = indexOf([
      { path: "a.ERB", text: erb(["@MAIN", "CALL HELPER, 1"]) },
      { path: "b.ERB", text: erb(["@X", "RETURN 0", "@HELPER, ARG", "RETURN 0"]) },
    ]);
    // cursor inside "HELPER" on line 1 (0-based), col ~7
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 1, character: 8 }, { path: "a.ERB" });
    expect(defs).toHaveLength(1);
    expect(defs[0].file).toBe("b.ERB");
    expect(defs[0].range.start.line).toBe(2); // @HELPER line
  });

  it("jumps from a GOTO to the label in the same function", () => {
    const { idx, parsed } = indexOf([{ path: "a.ERB", text: erb(["@F", "$TOP", "GOTO TOP"]) }]);
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 2, character: 8 }, { path: "a.ERB" });
    expect(defs).toEqual([{ file: "a.ERB", range: expect.objectContaining({ start: { line: 1, character: 1 } }) }]);
  });

  it("jumps from a #DEFINE use to its definition", () => {
    const { idx, parsed } = indexOf([
      { path: "h.ERH", text: "#DEFINE MAXLV 99" },
      { path: "a.ERB", text: erb(["@F", "X = MAXLV"]) },
    ]);
    // Re-index the ERH as an erh file so the define is registered.
    idx.addFile("h.ERH", "erh", parseSource("#DEFINE MAXLV 99", { kind: "erh" }));
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 1, character: 6 }, { path: "a.ERB" });
    expect(defs).toHaveLength(1);
    expect(defs[0].file).toBe("h.ERH");
  });

  it("jumps from a local variable use to its #DIM declaration", () => {
    const { idx, parsed } = indexOf([
      { path: "a.ERB", text: erb(["@F", "#DIM COUNTER", "COUNTER = 1", "X = COUNTER + 2"]) },
    ]);
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 3, character: 6 }, { path: "a.ERB" });
    expect(defs).toHaveLength(1);
    expect(defs[0].file).toBe("a.ERB");
    expect(defs[0].range.start).toEqual({ line: 1, character: 5 }); // #DIM COUNTER
  });

  it("jumps from a VARS-declared local to its declaration", () => {
    const { idx, parsed } = indexOf([{ path: "a.ERB", text: erb(["@F", "VARS MYNAME", "MYNAME = %MYNAME%"]) }]);
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 2, character: 0 }, { path: "a.ERB" });
    expect(defs).toHaveLength(1);
    expect(defs[0].range.start.line).toBe(1);
  });

  it("scopes a local #DIM to its own function (same name in two functions)", () => {
    const { idx, parsed } = indexOf([
      { path: "a.ERB", text: erb(["@A", "#DIM X", "X = 1", "@B", "#DIM X", "X = 2"]) },
    ]);
    // X used in @A (line 2) -> @A's #DIM (line 1)
    expect(findDefinition(parsed.get("a.ERB")!, idx, { line: 2, character: 0 }, { path: "a.ERB" })[0].range.start.line).toBe(1);
    // X used in @B (line 5) -> @B's #DIM (line 4), NOT @A's line 1
    expect(findDefinition(parsed.get("a.ERB")!, idx, { line: 5, character: 0 }, { path: "a.ERB" })[0].range.start.line).toBe(4);
  });

  it("does not resolve a local declared only in another function", () => {
    const { idx, parsed } = indexOf([
      { path: "a.ERB", text: erb(["@A", "#DIM ONLYA", "ONLYA = 1", "@B", "ONLYA = 2"]) },
    ]);
    // @B references ONLYA, which is private to @A and not a global -> no definition
    expect(findDefinition(parsed.get("a.ERB")!, idx, { line: 4, character: 0 }, { path: "a.ERB" })).toEqual([]);
  });

  it("prefers a function-local #DIM over an ERH global of the same name (shadowing)", () => {
    const { idx, parsed } = indexOf([
      { path: "a.ERB", text: erb(["@F", "#DIM SHARED", "SHARED = 1"]) },
    ]);
    idx.addFile("h.ERH", "erh", parseSource("#DIM SHARED", { kind: "erh" }));
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 2, character: 0 }, { path: "a.ERB" });
    expect(defs).toHaveLength(1);
    expect(defs[0].file).toBe("a.ERB"); // the local, not the ERH global
    expect(defs[0].range.start.line).toBe(1);
  });

  it("jumps from a CSV subscript name to the row in the CSV file", () => {
    const { idx, parsed } = indexOf([{ path: "a.ERB", text: erb(["@F", "X = CFLAG:優先順位"]) }]);
    idx.addCsv("/game/CSV/CFLAG.csv", parseNameCsv("0,技巧\r\n1,優先順位\r\n"));
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 1, character: 12 }, { path: "a.ERB" });
    expect(defs).toHaveLength(1);
    expect(defs[0].file).toBe("/game/CSV/CFLAG.csv");
    expect(defs[0].range.start).toEqual({ line: 1, character: 2 }); // 優先順位 in CFLAG.csv
  });

  it("resolves a local used as a subscript (index var), not just CSV names", () => {
    const { idx, parsed } = indexOf([
      { path: "a.ERB", text: erb(["@F", "#DIM LCOUNT", "FOR LCOUNT, 1, 5", "TALENT:LCOUNT:器用 = 1", "NEXT"]) },
    ]);
    idx.addCsv("/game/CSV/TALENT.csv", parseNameCsv("0,器用\r\n"));
    // LCOUNT as the subscript on the TALENT line -> its #DIM declaration (line 1)
    const local = findDefinition(parsed.get("a.ERB")!, idx, { line: 3, character: 8 }, { path: "a.ERB" });
    expect(local).toEqual([{ file: "a.ERB", range: expect.objectContaining({ start: { line: 1, character: 5 } }) }]);
    // the CSV constant subscript still resolves into the CSV file
    const csv = findDefinition(parsed.get("a.ERB")!, idx, { line: 3, character: 15 }, { path: "a.ERB" });
    expect(csv[0].file).toBe("/game/CSV/TALENT.csv");
  });

  it("resolves a subscript local even under a variable with no CSV family", () => {
    const { idx, parsed } = indexOf([
      { path: "a.ERB", text: erb(["@F", "#DIM LCOUNT", "X = LOCAL:LCOUNT"]) },
    ]);
    // LOCAL has no CSV family; LCOUNT subscript must still resolve to its #DIM
    const defs = findDefinition(parsed.get("a.ERB")!, idx, { line: 2, character: 12 }, { path: "a.ERB" });
    expect(defs).toEqual([{ file: "a.ERB", range: expect.objectContaining({ start: { line: 1, character: 5 } }) }]);
  });

  it("returns nothing when the cursor is not on a resolvable symbol", () => {
    const { idx, parsed } = indexOf([{ path: "a.ERB", text: erb(["@F", "X = 1 + 2"]) }]);
    expect(findDefinition(parsed.get("a.ERB")!, idx, { line: 1, character: 0 }, { path: "a.ERB" })).toEqual([]);
  });
});

describe("workspaceSymbols", () => {
  it("finds functions by case-insensitive substring", () => {
    const { idx } = indexOf([
      { path: "a.ERB", text: erb(["@TRAIN_START", "RETURN 0"]) },
      { path: "b.ERB", text: erb(["@SHOW_STATUS", "RETURN 0"]) },
    ]);
    expect(workspaceSymbols(idx, "train").map((s) => s.name)).toEqual(["TRAIN_START"]);
    expect(workspaceSymbols(idx, "").length).toBe(2); // empty query → all
  });
});
