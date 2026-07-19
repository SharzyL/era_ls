import { describe, expect, it } from "vitest";
import {
  collectStringLiterals,
  type Occurrence,
  parseRenames,
  planCsvRenames,
} from "../../src/cli/rename-csv.js";
import { parseSource } from "../../src/core/parse.js";
import { parseNameCsv } from "../../src/project/csv.js";
import { ProjectIndex } from "../../src/project/index.js";

const erb = (l: string[]) => l.join("\r\n");

describe("parseRenames", () => {
  it("parses type,orig,after; skips comments/blanks; flags malformed", () => {
    const { specs, malformed } = parseRenames(
      [";comment", "CFLAG,優先順位,priority", "", "# also comment", "TALENT, 勇敢 , brave ", "badrow", "A,B"].join("\r\n"),
    );
    expect(specs).toEqual([
      { type: "CFLAG", orig: "優先順位", after: "priority", line: 1 },
      { type: "TALENT", orig: "勇敢", after: "brave", line: 4 },
    ]);
    expect(malformed).toEqual([5, 6]);
  });
});

function plan(renamesText: string, erbFiles: Record<string, string>, csvs: Record<string, string>, force = false) {
  const index = new ProjectIndex();
  for (const [b, t] of Object.entries(csvs)) index.addCsv(`/g/CSV/${b}.csv`, parseNameCsv(t));
  const parsed = new Map<string, ReturnType<typeof parseSource>>();
  for (const [path, text] of Object.entries(erbFiles)) {
    const p = parseSource(text);
    index.addFile(path, "erb", p);
    parsed.set(path, p);
  }
  const { specs } = parseRenames(renamesText);
  const wanted = new Set(specs.map((s) => s.orig));
  const strings = new Map<string, Occurrence[]>();
  for (const [path, p] of parsed) collectStringLiterals(p, wanted, path, strings);
  return planCsvRenames(specs, index, strings, force);
}

describe("planCsvRenames", () => {
  it("plans the CSV row + subscript uses and warns on string literals", () => {
    const [r] = plan(
      "EXP,Ｖ経験,Vexp",
      {
        "a.ERB": erb(["@F", "X = EXP:Ｖ経験", "Y = GETNUM(EXP, \"Ｖ経験\")"]),
        "b.ERB": erb(["@G", "Z = EXP:Ｖ経験"]),
      },
      { EXP: "0,Ｖ経験\r\n" },
    );
    expect(r.status).toBe("ok");
    expect(r.family).toBe("EXP");
    expect(r.csvEdit?.file).toBe("/g/CSV/EXP.csv");
    expect(r.useEdits).toHaveLength(2); // EXP:Ｖ経験 in a.ERB and b.ERB
    expect(r.stringWarnings).toHaveLength(1); // GETNUM(EXP, "Ｖ経験")
    expect(r.stringWarnings[0].file).toBe("a.ERB");
  });

  it("is family-scoped: renaming a PALAM constant covers UP/DOWN/JUEL", () => {
    const [r] = plan(
      "PALAM,体力,HP",
      { "a.ERB": erb(["@F", "UP:体力 = 1", "DOWN:体力 = 2", "X = JUEL:体力"]) },
      { PALAM: "0,体力\r\n" },
    );
    expect(r.useEdits).toHaveLength(3); // UP, DOWN, JUEL
  });

  it("accepts a variable name as <type> (resolves to its family)", () => {
    const [r] = plan("UP,体力,HP", { "a.ERB": erb(["@F", "UP:体力 = 1"]) }, { PALAM: "0,体力\r\n" });
    expect(r.status).toBe("ok");
    expect(r.family).toBe("PALAM");
  });

  it("flags unknown type, missing name, and invalid target", () => {
    const results = plan(
      ["NOSUCH,a,b", "CFLAG,存在しない,x", "CFLAG,優先順位,bad name"].join("\r\n"),
      { "a.ERB": erb(["@F", "X = CFLAG:優先順位"]) },
      { CFLAG: "0,優先順位\r\n" },
    );
    expect(results[0].status).toBe("unknown-type");
    expect(results[1].status).toBe("not-found");
    expect(results[2].status).toBe("invalid-name");
  });

  it("warns when the target name already exists in the CSV", () => {
    const [r] = plan("CFLAG,優先順位,技巧", { "a.ERB": erb(["@F", "X = CFLAG:優先順位"]) }, { CFLAG: "0,優先順位\r\n1,技巧\r\n" });
    expect(r.status).toBe("ok");
    expect(r.warnings.join(" ")).toContain("already exists");
  });
});

const dispatcher = erb(["@COND(ARGS, ARG)", "SELECTCASE ARGS", 'CASE "昼"', "RETURNF 1", 'CASE "夜"', "RETURNF 2", "ENDSELECT"]);

describe("dispatch-key rename (@FUNC)", () => {
  it("plans the CASE branch plus every literal caller of that key", () => {
    const [r] = plan("@COND,昼,daytime", {
      "lib.ERB": dispatcher,
      "a.ERB": erb(["@MAIN", 'CALL COND, "昼"', 'X = COND("昼")']),
    }, {});
    expect(r.kind).toBe("dispatch");
    expect(r.status).toBe("ok");
    expect(r.family).toBe("COND");
    expect(r.useEdits).toHaveLength(3); // CASE "昼" + two callers
    expect(r.csvEdit).toBeNull();
  });

  it("accepts an arbitrary string as the new key (spaces, full-width)", () => {
    const [r] = plan("@COND,昼,朝 と 昼", { "lib.ERB": dispatcher, "a.ERB": erb(["@MAIN", 'CALL COND, "昼"']) }, {});
    expect(r.status).toBe("ok");
  });

  it("skips (unsafe) when a caller passes a variable in the dispatched argument", () => {
    const [r] = plan("@COND,昼,daytime", {
      "lib.ERB": dispatcher,
      "a.ERB": erb(["@MAIN", 'CALL COND, "昼"', "CALL COND, LOCAL"]),
    }, {});
    expect(r.status).toBe("unsafe");
    expect(r.useEdits).toHaveLength(0);
    expect(r.warnings[0]).toContain("variable");
  });

  it("--force renames the findable sites of an unsafe key and warns about the rest", () => {
    const [r] = plan(
      "@COND,昼,daytime",
      { "lib.ERB": dispatcher, "a.ERB": erb(["@MAIN", 'CALL COND, "昼"', "CALL COND, LOCAL"]) },
      {},
      true, // --force
    );
    expect(r.status).toBe("ok");
    expect(r.useEdits).toHaveLength(2); // CASE "昼" + the literal CALL COND, "昼"
    expect(r.warnings.some((w) => w.startsWith("forced:"))).toBe(true);
  });

  it("is safe when the variable is in a non-dispatched argument (position-aware)", () => {
    // COND dispatches on arg 0 (ARGS); the variable MODE is arg 1 (ARG).
    const [r] = plan("@COND,昼,daytime", {
      "lib.ERB": dispatcher,
      "a.ERB": erb(["@MAIN", 'CALL COND, "昼", MODE', 'X = COND("昼", RESULT)']),
    }, {});
    expect(r.status).toBe("ok");
    expect(r.useEdits.length).toBeGreaterThan(0);
  });

  it("skips (unsafe) when the dispatcher is dynamically reachable", () => {
    const [r] = plan("@COND,昼,daytime", {
      "lib.ERB": dispatcher,
      "a.ERB": erb(["@MAIN", 'CALL COND, "昼"', "TRYCALLFORM COND{X}"]),
    }, {});
    expect(r.status).toBe("unsafe");
    expect(r.warnings[0]).toContain("dynamic");
  });

  it("reports unknown function, missing key, and quote in the new name", () => {
    const results = plan(
      ["@NOPE,x,y", "@COND,朝,morning", '@COND,昼,ba"d'].join("\r\n"),
      { "lib.ERB": dispatcher, "a.ERB": erb(["@MAIN", 'CALL COND, "昼"']) },
      {},
    );
    expect(results[0].status).toBe("unknown-type");
    expect(results[1].status).toBe("not-found");
    expect(results[2].status).toBe("invalid-name");
  });
});
