import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/core/parse.js";
import { parseNameCsv } from "../../src/project/csv.js";
import { ProjectIndex } from "../../src/project/index.js";
import { findReferences } from "../../src/server/features/references.js";
import { computeRename, prepareRename } from "../../src/server/features/rename.js";

const erb = (l: string[]) => l.join("\r\n");

function build(files: { path: string; text: string }[], csvs: Record<string, string> = {}) {
  const idx = new ProjectIndex();
  const parsed = new Map<string, ReturnType<typeof parseSource>>();
  for (const f of files) {
    const p = parseSource(f.text);
    parsed.set(f.path, p);
    idx.addFile(f.path, "erb", p);
  }
  for (const [b, t] of Object.entries(csvs)) idx.addCsv(`/game/CSV/${b}.csv`, parseNameCsv(t));
  return { idx, parsed };
}

describe("computeRename", () => {
  it("renames a function across files (declaration + all call sites)", () => {
    const { idx, parsed } = build([
      { path: "a.ERB", text: erb(["@HELPER", "RETURN 0"]) },
      { path: "b.ERB", text: erb(["@X", "CALL HELPER", "X = HELPER()", "TRYCALL HELPER"]) },
    ]);
    const edits = computeRename(parsed.get("a.ERB")!, idx, { line: 0, character: 3 }, { path: "a.ERB" }, "AIDE");
    expect(edits).not.toBeNull();
    expect(edits?.filter((e) => e.file === "a.ERB")).toHaveLength(1); // the @decl
    expect(edits?.filter((e) => e.file === "b.ERB")).toHaveLength(3); // CALL, expr call, TRYCALL
    expect(edits?.every((e) => e.newText === "AIDE")).toBe(true);
  });

  it("renames a $label within its function", () => {
    const { idx, parsed } = build([{ path: "a.ERB", text: erb(["@F", "$TOP", "GOTO TOP", "GOTO TOP"]) }]);
    const edits = computeRename(parsed.get("a.ERB")!, idx, { line: 1, character: 1 }, { path: "a.ERB" }, "LOOP");
    expect(edits).toHaveLength(3); // $TOP decl + 2 GOTOs
  });

  it("renames a local variable, including subscript uses", () => {
    const { idx, parsed } = build([
      { path: "a.ERB", text: erb(["@F", "#DIM LCOUNT", "FOR LCOUNT, 1, 5", "TALENT:LCOUNT:0 = 1", "NEXT"]) },
    ]);
    // cursor on the subscript LCOUNT (line 3)
    const edits = computeRename(parsed.get("a.ERB")!, idx, { line: 3, character: 8 }, { path: "a.ERB" }, "IDX");
    // #DIM decl + FOR counter use + subscript use
    expect(edits).toHaveLength(3);
    expect(edits?.every((e) => e.file === "a.ERB" && e.newText === "IDX")).toBe(true);
  });

  it("rejects an invalid new name", () => {
    const { idx, parsed } = build([{ path: "a.ERB", text: erb(["@F", "$TOP", "GOTO TOP"]) }]);
    const pos = { line: 1, character: 1 };
    expect(computeRename(parsed.get("a.ERB")!, idx, pos, { path: "a.ERB" }, "bad name")).toBeNull();
    expect(computeRename(parsed.get("a.ERB")!, idx, pos, { path: "a.ERB" }, "ok:name")).toBeNull();
    expect(computeRename(parsed.get("a.ERB")!, idx, pos, { path: "a.ERB" }, "")).toBeNull();
  });

  it("renames a CSV constant across the CSV file and every subscript use", () => {
    const { idx, parsed } = build(
      [
        { path: "a.ERB", text: erb(["@F", "X = CFLAG:優先順位", "CFLAG:TARGET:優先順位 = 1"]) },
        { path: "b.ERB", text: erb(["@G", "Y = CFLAG:優先順位"]) },
      ],
      { CFLAG: "0,優先順位\r\n1,other\r\n" },
    );
    // cursor on the 優先順位 subscript in a.ERB
    const edits = computeRename(parsed.get("a.ERB")!, idx, { line: 1, character: 12 }, { path: "a.ERB" }, "優先度");
    expect(edits).not.toBeNull();
    expect(edits?.map((e) => e.file)).toContain("/game/CSV/CFLAG.csv"); // the CSV row
    expect(edits?.filter((e) => e.file === "a.ERB")).toHaveLength(2); // two subscript uses
    expect(edits?.filter((e) => e.file === "b.ERB")).toHaveLength(1);
    expect(edits?.every((e) => e.newText === "優先度")).toBe(true);
  });

  it("renames a palam.csv constant across every sibling variable (UP/DOWN/PALAM/JUEL)", () => {
    const { idx, parsed } = build(
      [{ path: "a.ERB", text: erb(["@F", "UP:体力 = 1", "DOWN:体力 = 2", "X = PALAM:体力 + JUEL:体力"]) }],
      { PALAM: "0,体力\r\n" },
    );
    // one CSV family (PALAM) serves UP, DOWN, PALAM, JUEL, ...
    const edits = computeRename(parsed.get("a.ERB")!, idx, { line: 1, character: 3 }, { path: "a.ERB" }, "HP");
    expect(edits).not.toBeNull();
    expect(edits?.map((e) => e.file)).toContain("/game/CSV/PALAM.csv"); // the row
    expect(edits?.filter((e) => e.file === "a.ERB")).toHaveLength(4); // UP, DOWN, PALAM, JUEL uses
  });
});

describe("prepareRename", () => {
  it("allows functions, labels and locals", () => {
    const { idx, parsed } = build([{ path: "a.ERB", text: erb(["@F", "#DIM V", "$TOP", "V = 1", "GOTO TOP"]) }]);
    const p = { path: "a.ERB" };
    expect(prepareRename(parsed.get("a.ERB")!, idx, { line: 0, character: 1 }, p)).not.toBeNull(); // @F
    expect(prepareRename(parsed.get("a.ERB")!, idx, { line: 2, character: 1 }, p)).not.toBeNull(); // $TOP
    expect(prepareRename(parsed.get("a.ERB")!, idx, { line: 3, character: 0 }, p)).not.toBeNull(); // V (local)
  });

  it("allows CSV constants but blocks builtins (with a reason)", () => {
    const { idx, parsed } = build([{ path: "a.ERB", text: erb(["@F", "X = CFLAG:優先順位"]) }], { CFLAG: "0,優先順位\r\n" });
    const p = { path: "a.ERB" };
    const cflag = prepareRename(parsed.get("a.ERB")!, idx, { line: 1, character: 5 }, p); // CFLAG (builtin)
    expect(cflag && "kind" in cflag && cflag.kind).toBe("builtin");
    const csv = prepareRename(parsed.get("a.ERB")!, idx, { line: 1, character: 12 }, p); // CSV constant
    expect(csv).not.toBeNull();
    expect(csv && "kind" in csv).toBe(false); // a plain Range, renameable
  });

  it("refuses a subscript that is not a known CSV constant", () => {
    const { idx, parsed } = build([{ path: "a.ERB", text: erb(["@F", "X = CFLAG:未定義"]) }], { CFLAG: "0,優先順位\r\n" });
    // 未定義 is not in CFLAG.csv and not a local -> nothing to rename completely
    expect(prepareRename(parsed.get("a.ERB")!, idx, { line: 1, character: 12 }, { path: "a.ERB" })).toBeNull();
  });
});

describe("findReferences (local variables)", () => {
  it("covers a local's head and subscript uses", () => {
    const { idx, parsed } = build([{ path: "a.ERB", text: erb(["@F", "#DIM V", "V = 1", "X = V + TALENT:V:0"]) }]);
    const refs = findReferences(parsed.get("a.ERB")!, idx, { line: 2, character: 0 }, { path: "a.ERB" }, false);
    expect(refs).toHaveLength(3); // V=1 target, V head, TALENT:V subscript
  });
});
