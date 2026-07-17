import { describe, expect, it } from "vitest";
import { diags, parse } from "../helpers.js";

/**
 * Tricky-but-valid ERB constructs that stress the parser (each once produced a
 * false positive). The example content here is neutral; only the structure
 * matters.
 */
describe("tricky ERB constructs", () => {
  it("function call as a subscript term", () => {
    const f = parse('@F\nX:GETNUM(EXP, "体力") = EXP:ARG:体力 - 1');
    expect(diags(f)).toEqual([]);
  });

  it("function-call subscript inside a SIF condition", () => {
    const f = parse("@F\nSIF DITEMTYPE:PLAYER:REVCOM(ARG) > 0\nX = 1");
    expect(diags(f)).toEqual([]);
  });

  it('nested @"..." inside %...% escapes the percent stop', () => {
    const f = parse('@F\nRESULTS = %TEXTR(@"%TEXTS("あ")%/%TEXTS("い")%")%');
    expect(diags(f)).toEqual([]);
  });

  it("deeply nested form/expr with two-argument calls", () => {
    const f = parse('@F\nPRINTFORM x%TEXTR(@"a%TEXTS("名前", PLAYER)%b/c%TEXTS("名前", PLAYER)%d")%');
    expect(diags(f)).toEqual([]);
  });

  it('@"..." as a subscript term', () => {
    const f = parse('@F\nSELECTCASE CSTR:ARG:@"%ARGS%種類"\nCASE "x"\nENDSELECT');
    expect(diags(f)).toEqual([]);
  });

  it('@"..." subscript on the assignment target', () => {
    const f = parse('@F\nCSTR:ARG:@"服%TOFULL(TOSTR(LCOUNT) )%" = %STR:記録%');
    expect(diags(f)).toEqual([]);
  });

  it("\\@...\\@ conditional as an expression term", () => {
    const f = parse('@F\nPRINTFORM %TEXTR("あ/い", \\@ X >= 5 ? う # \\@)%え');
    expect(diags(f)).toEqual([]);
  });

  it("\\@...\\@ with interpolation in the branches", () => {
    const f = parse('@F\nLOCALS = \\@ COND("状態") == X ? 自分 # %CALLNAME:COND("状態")% \\@の');
    expect(diags(f)).toEqual([]);
  });

  it("whitespace before call parentheses", () => {
    const f = parse('@F\nX = CLIENTWIDTH () / GETCONFIG("フォントサイズ") * 100');
    expect(diags(f)).toEqual([]);
  });

  it("comma-list and trailing-comma assignment RHS", () => {
    expect(diags(parse("@F\nX:2:体力 += 10 + RAND:10,"))).toEqual([]);
    expect(diags(parse("@F\nX:0 = 1, 2, 3"))).toEqual([]);
  });
});
