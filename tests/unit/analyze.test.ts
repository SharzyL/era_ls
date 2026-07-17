import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../../src/core/diagnostics.js";
import { parseSource } from "../../src/core/parse.js";
import { analyzeFile } from "../../src/project/analyze.js";
import { parseNameCsv } from "../../src/project/csv.js";
import { ProjectIndex } from "../../src/project/index.js";

const erb = (lines: string[]) => lines.join("\r\n");

interface FileSpec {
  path: string;
  kind?: "erb" | "erh";
  text: string;
}

function analyzeAll(files: FileSpec[], csvs: Record<string, string> = {}): Map<string, Diagnostic[]> {
  const idx = new ProjectIndex();
  const parsed = new Map<string, ReturnType<typeof parseSource>>();
  for (const f of files) {
    const kind = f.kind ?? "erb";
    const p = parseSource(f.text, { kind });
    parsed.set(f.path, p);
    idx.addFile(f.path, kind, p);
  }
  for (const [base, text] of Object.entries(csvs)) idx.addCsv(`${base}.csv`, parseNameCsv(text));
  const out = new Map<string, Diagnostic[]>();
  for (const [path, p] of parsed) out.set(path, analyzeFile(p, idx, { path }));
  return out;
}

const codesFor = (m: Map<string, Diagnostic[]>, path: string) => (m.get(path) ?? []).map((d) => d.code);
const one = (files: FileSpec[], csvs?: Record<string, string>) => codesFor(analyzeAll(files, csvs), files[0].path);

describe("unknown CALL/JUMP target (ERA200)", () => {
  it("accepts a call to a function defined in another file", () => {
    const m = analyzeAll([
      { path: "a.ERB", text: erb(["@MAIN", "CALL HELPER, 1"]) },
      { path: "b.ERB", text: erb(["@HELPER, ARG", "RETURN 0"]) },
    ]);
    expect(codesFor(m, "a.ERB")).toEqual([]);
  });

  it("flags a call to an undefined function", () => {
    expect(one([{ path: "a.ERB", text: erb(["@MAIN", "CALL NOPE"]) }])).toContain("ERA200");
  });

  it("accepts calls to event/system function names", () => {
    expect(one([{ path: "a.ERB", text: erb(["@MAIN", "CALL EVENTTRAIN", "CALL SHOW_STATUS"]) }])).toEqual([]);
  });

  it("never flags FORM-variant (dynamic) call targets", () => {
    expect(one([{ path: "a.ERB", text: erb(["@MAIN", "TRYCALLFORM EVENT_{X}"]) }])).toEqual([]);
  });

  it("downgrades TRY-variant unknown targets to a hint", () => {
    const d = analyzeAll([{ path: "a.ERB", text: erb(["@MAIN", "TRYCALL NOPE"]) }]).get("a.ERB") ?? [];
    expect(d).toHaveLength(1);
    expect(d[0].code).toBe("ERA200");
    expect(d[0].severity).toBe("hint");
  });

  it("resolves an expression funcall to a user #FUNCTION method", () => {
    const m = analyzeAll([
      { path: "a.ERB", text: erb(["@MAIN", "X = CALC(3)"]) },
      { path: "b.ERB", text: erb(["@CALC, ARG", "#FUNCTION", "RETURNF ARG * 2"]) },
    ]);
    expect(codesFor(m, "a.ERB")).toEqual([]);
  });
});

describe("duplicate function (ERA201)", () => {
  it("warns on a duplicate non-event function", () => {
    const m = analyzeAll([
      { path: "a.ERB", text: erb(["@FOO", "RETURN 0"]) },
      { path: "b.ERB", text: erb(["@FOO", "RETURN 0"]) },
    ]);
    // reported on the later definition only
    expect(codesFor(m, "a.ERB")).toEqual([]);
    expect(codesFor(m, "b.ERB")).toContain("ERA201");
  });

  it("does not warn on duplicate event functions (#PRI/#LATER)", () => {
    const m = analyzeAll([
      { path: "a.ERB", text: erb(["@EVENTTRAIN", "#PRI", "RETURN 0"]) },
      { path: "b.ERB", text: erb(["@EVENTTRAIN", "#LATER", "RETURN 0"]) },
    ]);
    expect(codesFor(m, "b.ERB")).not.toContain("ERA201");
  });
});

describe("GOTO undefined label (ERA203)", () => {
  it("accepts a GOTO to a label in the same function", () => {
    expect(one([{ path: "a.ERB", text: erb(["@F", "$TOP", "GOTO TOP"]) }])).toEqual([]);
  });

  it("flags a GOTO to a missing label", () => {
    expect(one([{ path: "a.ERB", text: erb(["@F", "GOTO MISSING"]) }])).toContain("ERA203");
  });

  it("does not resolve labels across functions", () => {
    expect(one([{ path: "a.ERB", text: erb(["@F", "GOTO OTHER", "@G", "$OTHER", "RETURN 0"]) }])).toContain("ERA203");
  });
});

describe("unknown CSV subscript name (ERA202)", () => {
  it("accepts a known CSV name", () => {
    expect(one([{ path: "a.ERB", text: erb(["@F", "X = CFLAG:優先順位"]) }], { CFLAG: "0,優先順位\r\n" })).toEqual([]);
  });

  it("flags an unknown CSV name", () => {
    expect(one([{ path: "a.ERB", text: erb(["@F", "X = CFLAG:存在しない"]) }], { CFLAG: "0,優先順位\r\n" })).toContain("ERA202");
  });

  it("skips validation when the CSV family is absent", () => {
    expect(one([{ path: "a.ERB", text: erb(["@F", "X = CFLAG:優先順位"]) }])).toEqual([]);
  });

  it("does not flag a variable/#DIM used as an index", () => {
    expect(one([{ path: "a.ERB", text: erb(["@F", "#DIM IDX", "X = CFLAG:IDX"]) }], { CFLAG: "0,優先順位\r\n" })).toEqual([]);
  });

  it("does not flag builtin character-index subscripts (TARGET)", () => {
    expect(one([{ path: "a.ERB", text: erb(["@F", "X = CFLAG:TARGET:優先順位"]) }], { CFLAG: "0,優先順位\r\n" })).toEqual([]);
  });
});

describe("unknown identifier (ERA204)", () => {
  it("does not flag builtins, locals, params, defines", () => {
    const m = analyzeAll(
      [
        { path: "h.ERH", kind: "erh", text: erb(["#DEFINE MAXLV 99"]) },
        { path: "a.ERB", text: erb(["@F, ARG", "#DIM MYLOCAL", "MYLOCAL = ARG + MAXLV + FLAG:0"]) },
      ],
    );
    expect(codesFor(m, "a.ERB")).toEqual([]);
  });

  it("treats VARI/VARS inline declarations as locals", () => {
    const m = analyzeAll([
      { path: "a.ERB", text: erb(["@F", "VARI MYCOUNT", "VARS MYNAME", "MYCOUNT = 1", "MYNAME = %MYCOUNT%"]) },
    ]);
    expect(codesFor(m, "a.ERB")).toEqual([]);
  });

  it("does not flag Emuera keyword operands (FORWARD/BACK)", () => {
    const m = analyzeAll([{ path: "a.ERB", text: erb(["@F", "SORTCHARA CFLAG:小番号, BACK", "SORTCHARA ABL:小番号, FORWARD"]) }]);
    expect(codesFor(m, "a.ERB")).toEqual([]);
  });
});
