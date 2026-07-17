import { describe, expect, it } from "vitest";
import { codes, diags, parse } from "../helpers.js";

const erb = (lines: string[]) => lines.join("\r\n");

describe("line classification", () => {
  it("parses a simple function with body", () => {
    const f = parse(erb(["@FOO, ARG, ARGS:1", "#DIM LCOUNT", "PRINTL hello", "RETURN 1"]));
    expect(diags(f)).toEqual([]);
    expect(f.functions).toHaveLength(1);
    const fn = f.functions[0];
    expect(fn.name).toBe("FOO");
    expect(fn.decl.params).toHaveLength(2);
    expect(fn.locals.has("LCOUNT")).toBe(true);
    expect(fn.body).toHaveLength(2);
  });

  it("skips comments and blank lines", () => {
    const f = parse(erb(["@F", ";comment", "", "　", "PRINTL x"]));
    expect(diags(f)).toEqual([]);
    expect(f.functions[0].body).toHaveLength(1);
  });

  it("reports statements before any function", () => {
    const f = parse(erb(["PRINTL orphan", "@F", "WAIT"]));
    expect(codes(f)).toContain("ERA107");
  });

  it("reports # lines away from a declaration", () => {
    const f = parse(erb(["@F", "PRINTL x", "#DIM LATE"]));
    expect(codes(f)).toContain("ERA102");
  });

  it("classifies assignments by variable type", () => {
    const f = parse(erb(["@F", "X = 1 + 2", "RESULTS = text with spaces %X%", "X += 5", "X:2 = 3"]));
    expect(diags(f)).toEqual([]);
    const [intAssign, strAssign] = f.functions[0].body;
    if (intAssign.kind === "assign") expect(intAssign.rhs?.kind).toBe("binary");
    if (strAssign.kind === "assign") expect(strAssign.rhs?.kind).toBe("form");
  });

  it("assignment to #DIMS local takes FORM text", () => {
    const f = parse(erb(["@F", "#DIMS MEMO", "MEMO = raw text ; still text? no: comment in form?"]));
    const assign = f.functions[0].body[0];
    if (assign.kind === "assign") expect(assign.rhs?.kind).toBe("form");
  });

  it("parses increment/decrement lines", () => {
    const f = parse(erb(["@F", "X ++", "++ X", "-- CFLAG:5"]));
    expect(diags(f)).toEqual([]);
    expect(f.functions[0].body.map((n) => n.kind)).toEqual(["incdec", "incdec", "incdec"]);
  });

  it("tolerates == as assignment (Emuera compat)", () => {
    const f = parse(erb(["@F", "X == 2"]));
    expect(diags(f)).toEqual([]);
    const n = f.functions[0].body[0];
    if (n.kind === "assign") expect(n.op).toBe("=");
  });

  it("rejects uninterpretable lines", () => {
    const f = parse(erb(["@F", "NOSUCHCMD ARG ARG"]));
    expect(codes(f)).toContain("ERA116");
  });

  it("requires whitespace after a command name", () => {
    const f = parse(erb(["@F", "PRINTL:oops"]));
    expect(codes(f)).toContain("ERA115");
  });

  it("collects labels and rejects duplicates per function", () => {
    const f = parse(erb(["@F", "$TOP", "GOTO TOP", "$TOP", "@G", "$TOP"]));
    expect(codes(f)).toContain("ERA111");
    // $TOP in @G is a different scope: only one duplicate reported
    expect(codes(f).filter((c) => c === "ERA111")).toHaveLength(1);
  });
});

describe("function declarations", () => {
  it("parses paren-style parameters with defaults", () => {
    const f = parse(erb(["@FOO(ARG, ARGS:1 = \"x\")", "WAIT"]));
    expect(diags(f)).toEqual([]);
    expect(f.functions[0].decl.params).toHaveLength(2);
    expect(f.functions[0].decl.params[1].default).not.toBeNull();
  });

  it("rejects event functions with parameters", () => {
    const f = parse(erb(["@EVENTTRAIN, ARG", "WAIT"]));
    expect(codes(f)).toContain("ERA133");
  });

  it("handles #FUNCTION and rejects conflicts", () => {
    const f = parse(erb(["@CALC", "#FUNCTION", "#FUNCTIONS", "RETURNF 1"]));
    expect(codes(f)).toContain("ERA106");
    expect(f.functions[0].attrs.isMethod).toBe(true);
    expect(f.functions[0].attrs.methodType).toBe("int");
  });

  it("warns on #PRI outside event functions", () => {
    const f = parse(erb(["@NOTEVENT", "#PRI", "WAIT"]));
    expect(codes(f)).toContain("ERA106");
  });

  it("accepts #PRI on event functions", () => {
    const f = parse(erb(["@EVENTTRAIN", "#PRI", "WAIT"]));
    expect(diags(f)).toEqual([]);
    expect(f.functions[0].attrs.isPri).toBe(true);
  });

  it("rejects duplicate #DIM names", () => {
    const f = parse(erb(["@F", "#DIM A2", "#DIM A2", "WAIT"]));
    expect(codes(f)).toContain("ERA105");
  });

  it("parses #DIM with keywords and sizes", () => {
    const f = parse(erb(["@F", "#DIMS DYNAMIC LOCALS2, 100", "WAIT"]));
    expect(diags(f)).toEqual([]);
    const local = f.functions[0].locals.get("LOCALS2");
    expect(local?.isStr).toBe(true);
    expect(local?.keywords).toEqual(["DYNAMIC"]);
  });
});

describe("blocks", () => {
  it("accepts balanced nesting", () => {
    const f = parse(
      erb([
        "@F",
        "IF X > 0",
        "  FOR X, 0, 10",
        "    SELECTCASE Y",
        "    CASE 1, 2 TO 5, IS >= 10",
        "      CONTINUE",
        "    CASEELSE",
        "      BREAK",
        "    ENDSELECT",
        "  NEXT",
        "ELSEIF X < 0",
        "  REPEAT 5",
        "  REND",
        "ELSE",
        "  WHILE X",
        "  WEND",
        "ENDIF",
      ]),
    );
    expect(diags(f)).toEqual([]);
  });

  it("reports unclosed blocks at function end", () => {
    const f = parse(erb(["@F", "IF X", "PRINTL x", "@G", "WAIT"]));
    expect(codes(f)).toContain("ERA121");
  });

  it("reports mismatched closers", () => {
    const f = parse(erb(["@F", "FOR X, 0, 3", "WEND"]));
    expect(codes(f)).toContain("ERA120"); // WEND w/o WHILE
    expect(codes(f)).toContain("ERA121"); // FOR unclosed
  });

  it("reports ELSE outside IF and CASE outside SELECTCASE", () => {
    const f = parse(erb(["@F", "ELSE", "CASE 1"]));
    expect(codes(f).filter((c) => c === "ERA120")).toHaveLength(2);
  });

  it("reports statements between SELECTCASE and first CASE", () => {
    const f = parse(erb(["@F", "SELECTCASE X", "PRINTL bad", "CASE 1", "ENDSELECT"]));
    expect(codes(f)).toContain("ERA123");
  });

  it("reports BREAK outside loops", () => {
    const f = parse(erb(["@F", "BREAK"]));
    expect(codes(f)).toContain("ERA125");
  });

  it("warns on nested REPEAT", () => {
    const f = parse(erb(["@F", "REPEAT 3", "REPEAT 2", "REND", "REND"]));
    expect(codes(f)).toContain("ERA130");
  });

  it("validates PRINTDATA structure", () => {
    const ok = parse(erb(["@F", "PRINTDATA", "DATA one", "DATALIST", "DATAFORM %RESULTS%", "ENDLIST", "ENDDATA"]));
    expect(diags(ok)).toEqual([]);
    const bad = parse(erb(["@F", "PRINTDATA", "PRINTL not allowed", "ENDDATA"]));
    expect(codes(bad)).toContain("ERA126");
  });

  it("rejects $labels inside PRINTDATA", () => {
    const f = parse(erb(["@F", "PRINTDATA", "$L", "ENDDATA"]));
    expect(codes(f)).toContain("ERA127");
  });

  it("handles TRYC...CATCH...ENDCATCH", () => {
    const f = parse(erb(["@F", "TRYCCALL MAYBE", "CATCH", "PRINTL failed", "ENDCATCH"]));
    expect(diags(f)).toEqual([]);
  });
});

describe("SIF", () => {
  it("accepts a normal SIF", () => {
    const f = parse(erb(["@F", "SIF X > 1", "PRINTL yes"]));
    expect(diags(f)).toEqual([]);
  });

  it("rejects SIF followed by structural lines", () => {
    const f = parse(erb(["@F", "SIF X", "IF Y", "ENDIF"]));
    expect(codes(f)).toContain("ERA124");
  });

  it("rejects SIF followed by a label", () => {
    const f = parse(erb(["@F", "SIF X", "$L"]));
    expect(codes(f)).toContain("ERA124");
  });

  it("rejects SIF at end of function", () => {
    const f = parse(erb(["@F", "SIF X"]));
    expect(codes(f)).toContain("ERA124");
  });

  it("notes blank/comment gaps after SIF", () => {
    const f = parse(erb(["@F", "SIF X", ";gap", "PRINTL y"]));
    expect(codes(f)).toContain("ERA131");
  });
});

describe("preprocessor", () => {
  it("skips [SKIPSTART]...[SKIPEND] content", () => {
    const f = parse(erb(["@F", "[SKIPSTART]", "totally ((( invalid", "@NOTAFUNC((", "[SKIPEND]", "WAIT"]));
    expect(diags(f)).toEqual([]);
    expect(f.functions).toHaveLength(1);
  });

  it("reports unmatched [SKIPEND] and missing [SKIPEND]", () => {
    expect(codes(parse(erb(["@F", "[SKIPEND]"])))).toContain("ERA109");
    expect(codes(parse(erb(["@F", "[SKIPSTART]"])))).toContain("ERA109");
  });

  it("warns on junk after preprocessor", () => {
    const f = parse(erb(["@F", "[SKIPSTART] junk", "[SKIPEND]"]));
    expect(codes(f)).toContain("ERA118");
  });

  it("rejects unknown preprocessor tokens", () => {
    const f = parse(erb(["@F", "[FOOBAR]"]));
    expect(codes(f)).toContain("ERA108");
  });
});

describe("line concatenation", () => {
  it("joins { ... } into one logical line", () => {
    const f = parse(erb(["@F", "{", "CALL FOO,", "1, 2", "}"]));
    expect(diags(f)).toEqual([]);
    const call = f.functions[0].body[0];
    expect(call.kind).toBe("stmt");
    expect(f.functions[0].calls[0]?.name).toBe("FOO");
  });

  it("reports stray } and unclosed {", () => {
    expect(codes(parse(erb(["@F", "}"])))).toContain("ERA117");
    expect(codes(parse(erb(["@F", "{", "PRINTL x"])))).toContain("ERA117");
  });
});

describe("reference collection", () => {
  it("collects CALL / TRYCALL / JUMP targets", () => {
    const f = parse(erb(["@F", "CALL FOO, 1", "TRYCALL BAR", "JUMP BAZ(2)"]));
    const calls = f.functions[0].calls;
    expect(calls.map((c) => c.name)).toEqual(["FOO", "BAR", "BAZ"]);
    expect(calls[1].tolerant).toBe(true);
  });

  it("collects GOTO targets separately", () => {
    const f = parse(erb(["@F", "$TOP", "GOTO TOP"]));
    expect(f.functions[0].gotos.map((g) => g.name)).toEqual(["TOP"]);
  });

  it("treats literal CALLFORM targets as static calls", () => {
    const f = parse(erb(["@F", "TRYCALLFORM KOJO_EVENT"]));
    expect(f.functions[0].calls[0]).toMatchObject({ name: "KOJO_EVENT", tolerant: true });
  });

  it("does not resolve interpolated CALLFORM targets", () => {
    const f = parse(erb(["@F", "TRYCALLFORM EVENT_K{X}_K%RESULTS%"]));
    expect(f.functions[0].calls).toHaveLength(0);
    expect(diags(f)).toEqual([]);
  });

  it("collects expression funcalls as call refs", () => {
    const f = parse(erb(["@F", "X = MYFUNC(1) + 2"]));
    expect(f.functions[0].calls.map((c) => c.name)).toEqual(["MYFUNC"]);
  });

  it("collects variable refs with subscripts, skipping bare-name subs", () => {
    const f = parse(erb(["@F", "X = CFLAG:TARGET:優先順位"]));
    const refs = f.functions[0].varRefs.map((r) => r.name);
    expect(refs).toContain("CFLAG");
    expect(refs).not.toContain("優先順位");
  });
});

describe("ERH files", () => {
  it("parses #DEFINE and #DIM globals", () => {
    const f = parse(erb(["#DEFINE 身体番号 20", "#DIM GLOBAL_FLAG, 100", "#DIMS GLOBAL_NAME"]), { kind: "erh" });
    expect(diags(f)).toEqual([]);
    expect(f.defines.map((d) => d.name)).toEqual(["身体番号"]);
    expect(f.globals.map((g) => g.name)).toEqual(["GLOBAL_FLAG", "GLOBAL_NAME"]);
  });

  it("rejects statements in ERH", () => {
    const f = parse(erb(["#DIM X2", "PRINTL nope"]), { kind: "erh" });
    expect(codes(f)).toContain("ERA132");
  });

  it("rejects #DEFINE in ERB files", () => {
    const f = parse(erb(["@F", "#DEFINE X 1", "WAIT"]));
    expect(codes(f)).toContain("ERA103");
  });
});
