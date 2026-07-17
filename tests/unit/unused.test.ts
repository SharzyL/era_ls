import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../../src/core/diagnostics.js";
import { parseSource } from "../../src/core/parse.js";
import { type AnalyzeOptions, analyzeFile } from "../../src/project/analyze.js";
import { ProjectIndex } from "../../src/project/index.js";

const erb = (lines: string[]) => lines.join("\r\n");

interface FileSpec {
  path: string;
  text: string;
}

function run(files: FileSpec[], opts: AnalyzeOptions = { unused: true }): Map<string, Diagnostic[]> {
  const idx = new ProjectIndex();
  const parsed = new Map<string, ReturnType<typeof parseSource>>();
  for (const f of files) {
    const p = parseSource(f.text, { kind: "erb" });
    parsed.set(f.path, p);
    idx.addFile(f.path, "erb", p);
  }
  const out = new Map<string, Diagnostic[]>();
  for (const [path, p] of parsed) out.set(path, analyzeFile(p, idx, { path }, opts));
  return out;
}

const msgs = (m: Map<string, Diagnostic[]>, path: string, code: string) =>
  (m.get(path) ?? []).filter((d) => d.code === code).map((d) => d.message);

describe("unused function (ERA205)", () => {
  it("flags functions with no static caller, excluding called/event/system", () => {
    const m = run([
      {
        path: "a.ERB",
        text: erb([
          "@CALLER",
          "CALL USED",
          "@USED",
          "RETURN 0",
          "@ORPHAN",
          "RETURN 0",
          "@EVENTFIRST",
          "RETURN 0",
          "@SYSTEM_TITLE",
          "RETURN 0",
        ]),
      },
    ]);
    const flagged = msgs(m, "a.ERB", "ERA205");
    expect(flagged).toContain("function @CALLER is never called");
    expect(flagged).toContain("function @ORPHAN is never called");
    expect(flagged.join()).not.toMatch(/USED|EVENTFIRST|SYSTEM_TITLE/);
    expect(flagged).toHaveLength(2);
  });

  it("does not flag a function reachable through a dynamic *FORM prefix", () => {
    const m = run([
      {
        path: "a.ERB",
        text: erb(["@DISPATCH", "TRYCALLFORM COM_ABLE{LCOUNT}", "@COM_ABLE0", "RETURN 0", "@COM_ABLE1", "RETURN 0"]),
      },
    ]);
    const flagged = msgs(m, "a.ERB", "ERA205");
    // The COM_ABLE* family is reachable via TRYCALLFORM COM_ABLE{...}; only the
    // dispatcher itself (not name-matched by the prefix) is unused.
    expect(flagged).toEqual(["function @DISPATCH is never called"]);
  });

  it("is off by default", () => {
    const m = run([{ path: "a.ERB", text: erb(["@ORPHAN", "RETURN 0"]) }], {});
    expect(msgs(m, "a.ERB", "ERA205")).toEqual([]);
  });
});

const lib = (path = "lib.ERB"): FileSpec => ({
  path,
  text: erb(["@COND(ARGS, ARG)", "SELECTCASE ARGS", 'CASE "昼"', "RETURNF 1", 'CASE "夜"', "RETURNF 2", "ENDSELECT"]),
});

describe("unused dispatch CASE (ERA206)", () => {
  it("flags a CASE no literal caller reaches, when every caller is literal", () => {
    const m = run([lib(), { path: "a.ERB", text: erb(["@MAIN", 'CALL COND, "昼"']) }]);
    const flagged = msgs(m, "lib.ERB", "ERA206");
    expect(flagged).toEqual(['CASE "夜" in @COND is never dispatched by any caller']);
  });

  it("is suppressed when a caller passes a non-literal argument", () => {
    const m = run([lib(), { path: "a.ERB", text: erb(["@MAIN", 'CALL COND, "昼"', "CALL COND, LOCAL"]) }]);
    expect(msgs(m, "lib.ERB", "ERA206")).toEqual([]);
  });

  it("is suppressed when the dispatcher is dynamically reachable", () => {
    const m = run([lib(), { path: "a.ERB", text: erb(["@MAIN", 'CALL COND, "昼"', "TRYCALLFORM COND{X}"]) }]);
    expect(msgs(m, "lib.ERB", "ERA206")).toEqual([]);
  });

  it("does not run for a dispatcher with no callers at all", () => {
    const m = run([lib()]);
    expect(msgs(m, "lib.ERB", "ERA206")).toEqual([]);
  });
});
