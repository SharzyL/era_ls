import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/core/parse.js";
import { computeSemanticTokens, type SemToken } from "../../src/server/features/semantic.js";
import { parseNameCsv } from "../../src/project/csv.js";
import { ProjectIndex } from "../../src/project/index.js";

const erb = (lines: string[]) => lines.join("\r\n");

function tokensFor(text: string, csvs: Record<string, string> = {}): SemToken[] {
  const index = new ProjectIndex();
  const parsed = parseSource(text);
  index.addFile("a.ERB", "erb", parsed);
  for (const [b, t] of Object.entries(csvs)) index.addCsv(`${b}.csv`, parseNameCsv(t));
  return computeSemanticTokens(parsed, text, index);
}

/** The token whose span covers (line, char), if any. */
function at(tokens: SemToken[], line: number, char: number): SemToken | undefined {
  return tokens.find((t) => t.line === line && char >= t.char && char < t.char + t.length);
}

describe("computeSemanticTokens", () => {
  it("classifies a function declaration, params, command, number, string", () => {
    const text = erb(["@CALC, ARG", "\tPRINTL hello", "\tX = 42"]);
    const t = tokensFor(text);
    expect(at(t, 0, 1)?.type).toBe("function"); // CALC
    expect(at(t, 0, 1)?.mods).toContain("declaration");
    expect(at(t, 0, 7)?.type).toBe("parameter"); // ARG
    expect(at(t, 1, 1)?.type).toBe("keyword"); // PRINTL
    expect(at(t, 1, 8)?.type).toBe("string"); // hello (raw arg)
    expect(at(t, 2, 5)?.type).toBe("number"); // 42
  });

  it("classifies variables and CSV subscript names", () => {
    const t = tokensFor(erb(["@F", "\tX = CFLAG:優先順位 + LOCAL:0"]), { CFLAG: "0,優先順位\r\n" });
    // CFLAG is a builtin variable
    const cflag = at(t, 1, 5);
    expect(cflag?.type).toBe("variable");
    expect(cflag?.mods).toContain("defaultLibrary");
    // 優先順位 is a CSV constant name
    expect(at(t, 1, 11)?.type).toBe("enumMember");
  });

  it("classifies call targets and labels", () => {
    const t = tokensFor(erb(["@F", "\tCALL HELPER", "\t$TOP", "\tGOTO TOP"]));
    expect(at(t, 1, 7)?.type).toBe("function"); // HELPER call target
    expect(at(t, 2, 2)?.type).toBe("property"); // $TOP label
    expect(at(t, 2, 2)?.mods).toContain("declaration");
    expect(at(t, 3, 7)?.type).toBe("property"); // GOTO TOP target
  });

  it("classifies builtin methods in expressions", () => {
    const t = tokensFor(erb(["@F", "\tX = RAND(10)"]));
    const rand = at(t, 1, 6);
    expect(rand?.type).toBe("method");
    expect(rand?.mods).toContain("defaultLibrary");
  });

  it("classifies comments, including trailing ones, but not ; inside strings", () => {
    const t = tokensFor(erb([";full line comment", "@F", "\tX = 1 ; trailing", "\tPRINTFORM a;b%X%"]));
    expect(at(t, 0, 0)?.type).toBe("comment");
    expect(at(t, 2, 8)?.type).toBe("comment"); // ; trailing
    // the ';' in the PRINTFORM text is string content, not a comment
    expect(at(t, 3, 12)?.type).toBe("string");
  });

  it("highlights #-directives (#FUNCTION/#FUNCTIONS/#DIM) as keywords with their names", () => {
    const t = tokensFor(erb(["@CALC, ARG", "#FUNCTIONS", "#DIM COUNTER", "#DIMS NAME", "RETURNF 1"]));
    expect(at(t, 1, 0)?.type).toBe("keyword"); // whole #FUNCTIONS directive (incl. '#')
    expect(at(t, 1, 5)?.type).toBe("keyword"); // still inside #FUNCTIONS
    expect(at(t, 2, 0)?.type).toBe("keyword"); // #DIM
    expect(at(t, 2, 5)?.type).toBe("variable"); // COUNTER
    expect(at(t, 2, 5)?.mods).toContain("declaration");
    expect(at(t, 3, 6)?.type).toBe("variable"); // NAME (#DIMS is 5 chars + space)
  });

  it("classifies #DEFINE and its name in ERH", () => {
    const index = new ProjectIndex();
    const parsed = parseSource("#DEFINE MAXLV 99\n#DIM GLOBAL_X", { kind: "erh" });
    index.addFile("h.ERH", "erh", parsed);
    const t = computeSemanticTokens(parsed, "#DEFINE MAXLV 99\n#DIM GLOBAL_X", index);
    expect(at(t, 0, 0)?.type).toBe("keyword"); // #DEFINE directive
    expect(at(t, 0, 8)?.type).toBe("macro"); // MAXLV
    expect(at(t, 1, 0)?.type).toBe("keyword"); // #DIM
    expect(at(t, 1, 5)?.type).toBe("variable"); // GLOBAL_X
  });

  it("emits tokens sorted by position", () => {
    const t = tokensFor(erb(["@F", "\tX = CFLAG:0 + 1"]));
    for (let i = 1; i < t.length; i++) {
      const prev = t[i - 1];
      const cur = t[i];
      expect(cur.line > prev.line || (cur.line === prev.line && cur.char >= prev.char + prev.length)).toBe(true);
    }
  });
});
