import { describe, expect, it } from "vitest";
import type { BinaryExpr, Expr, TernaryExpr, VarExpr } from "../../src/core/ast.js";
import { DiagnosticSink } from "../../src/core/diagnostics.js";
import { Scanner } from "../../src/core/lexer.js";
import { parseExpression } from "../../src/core/parser/expression.js";
import { LogicalLine } from "../../src/core/text.js";

function expr(text: string): { e: Expr; sink: DiagnosticSink; sc: Scanner } {
  const sc = new Scanner(LogicalLine.fromPhysical({ line: 0, text }));
  const sink = new DiagnosticSink();
  const e = parseExpression(sc, sink);
  return { e, sink, sc };
}

describe("parseExpression", () => {
  it("parses numbers incl. hex/binary/exponent", () => {
    expect(expr("42").e).toMatchObject({ kind: "num", value: 42n });
    expect(expr("0x1F").e).toMatchObject({ kind: "num", value: 31n });
    expect(expr("0b101").e).toMatchObject({ kind: "num", value: 5n });
    expect(expr("2p10").e).toMatchObject({ kind: "num", value: 2048n });
    expect(expr("3e2").e).toMatchObject({ kind: "num", value: 300n });
  });

  it("applies * over + precedence", () => {
    const { e } = expr("1 + 2 * 3");
    const b = e as BinaryExpr;
    expect(b.op).toBe("+");
    expect((b.right as BinaryExpr).op).toBe("*");
  });

  it("shift binds tighter than comparison", () => {
    const { e } = expr("1 << 2 >= 3");
    expect((e as BinaryExpr).op).toBe(">=");
  });

  it("parses logical / bit operators incl. ^^ !& !|", () => {
    for (const op of ["&&", "||", "^^", "!&", "!|", "&", "|", "^"]) {
      const { e, sink } = expr(`1 ${op} 0`);
      expect(sink.items).toEqual([]);
      expect((e as BinaryExpr).op).toBe(op);
    }
  });

  it("parses ternary cond ? a # b", () => {
    const { e, sink } = expr("A > 1 ? 10 # 20");
    expect(sink.items).toEqual([]);
    const t = e as TernaryExpr;
    expect(t.kind).toBe("ternary");
    expect((t.cond as BinaryExpr).op).toBe(">");
  });

  it("parses variable subscript chains flat", () => {
    const { e } = expr("CFLAG:ACTOR:信頼度");
    const v = e as VarExpr;
    expect(v.kind).toBe("var");
    expect(v.name).toBe("CFLAG");
    expect(v.subs).toHaveLength(2);
    expect(v.subs[0]).toMatchObject({ kind: "var", name: "ACTOR" });
    expect(v.subs[1]).toMatchObject({ kind: "var", name: "信頼度" });
  });

  it("parses parenthesized subscripts as full expressions", () => {
    const { e, sink } = expr("FLAG:(A + 1)");
    expect(sink.items).toEqual([]);
    const v = e as VarExpr;
    expect(v.subs[0].kind).toBe("binary");
  });

  it("parses function calls with omitted args", () => {
    const { e, sink } = expr('LIMIT(A, , 100)');
    expect(sink.items).toEqual([]);
    expect(e).toMatchObject({ kind: "funcall", name: "LIMIT" });
    if (e.kind === "funcall") {
      expect(e.args).toHaveLength(3);
      expect(e.args[1]).toBeNull();
    }
  });

  it("parses string literals with escapes", () => {
    const { e } = expr('"a\\"b\\nc"');
    expect(e).toMatchObject({ kind: "str", value: 'a"b\nc' });
  });

  it("parses @\"...\" form strings with interpolation", () => {
    const { e, sink } = expr('@"[%RESULTS%]"');
    expect(sink.items).toEqual([]);
    expect(e.kind).toBe("form");
  });

  it("parses unary operators", () => {
    const { e } = expr("!A && ~B");
    expect((e as BinaryExpr).left).toMatchObject({ kind: "unary", op: "!" });
  });

  it("stops cleanly at a comment", () => {
    const { e, sink, sc } = expr("A + 1 ; trailing comment");
    expect(sink.items).toEqual([]);
    expect((e as BinaryExpr).op).toBe("+");
    expect(sc.eos).toBe(true);
  });

  it("reports unterminated ternary", () => {
    const { sink } = expr("A ? 1");
    expect(sink.items.some((d) => d.code === "ERA112")).toBe(true);
  });

  it("reports unterminated strings", () => {
    const { sink } = expr('"abc');
    expect(sink.items.some((d) => d.code === "ERA113")).toBe(true);
  });

  it("recovers with an error node on garbage", () => {
    const { e, sink } = expr(")");
    expect(e.kind).toBe("error");
    expect(sink.items.length).toBeGreaterThan(0);
  });

  it("parses Japanese identifiers", () => {
    const { e } = expr("TALENT:几帳面 == 1");
    const b = e as BinaryExpr;
    expect((b.left as VarExpr).subs[0]).toMatchObject({ name: "几帳面" });
  });
});
