import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/core/parse.js";
import { ProjectIndex } from "../../src/project/index.js";
import { prepareRename, renameBlock } from "../../src/server/features/rename.js";

const erb = (l: string[]) => l.join("\r\n");

function build(files: { path: string; text: string }[]) {
  const index = new ProjectIndex();
  const parsed = new Map<string, ReturnType<typeof parseSource>>();
  for (const f of files) {
    const p = parseSource(f.text);
    parsed.set(f.path, p);
    index.addFile(f.path, "erb", p);
  }
  return { index, parsed };
}

const dispatcher = erb(["@COND(ARGS, ARG)", "SELECTCASE ARGS", 'CASE "昼"', "RETURNF 1", 'CASE "夜"', "RETURNF 2", "ENDSELECT"]);

describe("renameBlock: dispatch keys", () => {
  it("blocks a CASE key as unsafe and cites the variable caller(s)", () => {
    const { index, parsed } = build([
      { path: "lib.ERB", text: dispatcher },
      { path: "a.ERB", text: erb(["@MAIN", 'CALL COND, "昼"', "CALL COND, LOCAL"]) },
    ]);
    // cursor on CASE "昼" (lib line 2)
    const b = renameBlock(parsed.get("lib.ERB")!, index, { line: 2, character: 6 });
    expect(b?.kind).toBe("dispatch-unsafe");
    if (b?.kind !== "dispatch-unsafe") throw new Error("wrong kind");
    expect(b.func).toBe("COND");
    expect(b.key).toBe("昼");
    expect(b.total).toBe(1); // the CALL COND, LOCAL site
    expect(b.examples[0].file).toBe("a.ERB");
  });

  it("blocks a caller's key argument the same way", () => {
    const { index, parsed } = build([
      { path: "lib.ERB", text: dispatcher },
      { path: "a.ERB", text: erb(["@MAIN", 'X = COND("昼")', "CALL COND, MODE"]) },
    ]);
    // cursor inside "昼" of COND("昼") on a.ERB line 1
    const b = renameBlock(parsed.get("a.ERB")!, index, { line: 1, character: 11 });
    expect(b?.kind).toBe("dispatch-unsafe");
  });

  it("reports a fully-static dispatcher as safe (points to the batch tool)", () => {
    const { index, parsed } = build([
      { path: "lib.ERB", text: dispatcher },
      { path: "a.ERB", text: erb(["@MAIN", 'CALL COND, "昼"']) },
    ]);
    const b = renameBlock(parsed.get("lib.ERB")!, index, { line: 2, character: 6 });
    expect(b?.kind).toBe("dispatch-safe");
  });

  it("a variable in a NON-dispatched argument does not block (position-aware)", () => {
    // @COND dispatches on ARGS (param 0); MODE is the ARG (param 1) numeric slot.
    const { index, parsed } = build([
      { path: "lib.ERB", text: dispatcher },
      { path: "a.ERB", text: erb(["@MAIN", 'CALL COND, "昼", MODE', 'X = COND("夜", RESULT)']) },
    ]);
    const b = renameBlock(parsed.get("lib.ERB")!, index, { line: 2, character: 6 }); // CASE "昼"
    expect(b?.kind).toBe("dispatch-safe");
  });

  it("a FORM-string caller blocks only keys sharing its static prefix", () => {
    const prefixed = erb(["@COND(ARGS, ARG)", "SELECTCASE ARGS", 'CASE "初期技巧"', "RETURNF 1", 'CASE "嘔吐確率"', "RETURNF 2", "ENDSELECT"]);
    const { index, parsed } = build([
      { path: "lib.ERB", text: prefixed },
      { path: "a.ERB", text: erb(["@MAIN", 'X = COND(@"初期%TYPE%", ARG)']) },
    ]);
    // "初期技巧" shares the @"初期%…%" prefix → could be produced → unsafe.
    expect(renameBlock(parsed.get("lib.ERB")!, index, { line: 2, character: 6 })?.kind).toBe("dispatch-unsafe");
    // "嘔吐確率" can never be produced by @"初期%…%" → safe.
    expect(renameBlock(parsed.get("lib.ERB")!, index, { line: 4, character: 6 })?.kind).toBe("dispatch-safe");
  });

  it("a bare-variable caller blocks every key (value unknown)", () => {
    const prefixed = erb(["@COND(ARGS, ARG)", "SELECTCASE ARGS", 'CASE "初期技巧"', "RETURNF 1", 'CASE "嘔吐確率"', "RETURNF 2", "ENDSELECT"]);
    const { index, parsed } = build([
      { path: "lib.ERB", text: prefixed },
      { path: "a.ERB", text: erb(["@MAIN", "CALL COND, MODE"]) },
    ]);
    expect(renameBlock(parsed.get("lib.ERB")!, index, { line: 4, character: 6 })?.kind).toBe("dispatch-unsafe");
  });
});

describe("renameBlock: other symbols", () => {
  it("flags a builtin command", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "PRINTL hi"]) }]);
    expect(renameBlock(parsed.get("a.ERB")!, index, { line: 1, character: 2 })?.kind).toBe("builtin");
  });

  it("flags a builtin variable", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "X = RESULT"]) }]);
    expect(renameBlock(parsed.get("a.ERB")!, index, { line: 1, character: 5 })?.kind).toBe("builtin");
  });

  it("returns null on a non-symbol token (a number literal)", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@F", "RETURN 0"]) }]);
    expect(renameBlock(parsed.get("a.ERB")!, index, { line: 1, character: 7 })).toBeNull();
  });
});

describe("prepareRename", () => {
  it("returns a plain Range for a renameable user function", () => {
    const { index, parsed } = build([{ path: "a.ERB", text: erb(["@MAIN", "CALL HELP"]) }, { path: "b.ERB", text: erb(["@HELP"]) }]);
    const r = prepareRename(parsed.get("a.ERB")!, index, { line: 1, character: 8 }, { path: "a.ERB" });
    expect(r).not.toBeNull();
    expect(r && "kind" in r).toBe(false); // a Range, not a block
  });

  it("returns a block for a dispatch key", () => {
    const { index, parsed } = build([
      { path: "lib.ERB", text: dispatcher },
      { path: "a.ERB", text: erb(["@MAIN", "CALL COND, LOCAL"]) },
    ]);
    const r = prepareRename(parsed.get("lib.ERB")!, index, { line: 2, character: 6 }, { path: "lib.ERB" });
    expect(r && "kind" in r && r.kind).toBe("dispatch-unsafe");
  });
});
