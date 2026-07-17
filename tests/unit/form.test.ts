import { describe, expect, it } from "vitest";
import type { FormExpr } from "../../src/core/ast.js";
import { DiagnosticSink } from "../../src/core/diagnostics.js";
import { Scanner } from "../../src/core/lexer.js";
import { type FormEnd, parseFormString } from "../../src/core/parser/form.js";
import { LogicalLine } from "../../src/core/text.js";

function form(text: string, end: FormEnd = "eol"): { f: FormExpr; sink: DiagnosticSink; sc: Scanner } {
  const sc = new Scanner(LogicalLine.fromPhysical({ line: 0, text }));
  const sink = new DiagnosticSink();
  const f = parseFormString(sc, sink, end);
  return { f, sink, sc };
}

describe("parseFormString", () => {
  it("keeps plain text incl. semicolons literal", () => {
    const { f, sink } = form("こんにちは; not a comment");
    expect(sink.items).toEqual([]);
    expect(f.parts).toHaveLength(1);
    expect(f.parts[0]).toMatchObject({ kind: "text", text: "こんにちは; not a comment" });
  });

  it("parses %expr% and {expr} interpolation", () => {
    const { f, sink } = form("HP: {X} / %RESULTS% end");
    expect(sink.items).toEqual([]);
    expect(f.parts.map((p) => p.kind)).toEqual(["text", "brace", "text", "percent", "text"]);
  });

  it("parses width/alignment arguments", () => {
    const { f, sink } = form("%RESULTS, 20, LEFT%!");
    expect(sink.items).toEqual([]);
    expect(f.parts[0].kind).toBe("percent");
  });

  it("handles escapes: \\% \\{ \\s \\t \\n", () => {
    const { f, sink } = form("100\\% \\{x\\} a\\sb");
    expect(sink.items).toEqual([]);
    expect(f.parts[0]).toMatchObject({ kind: "text", text: "100% {x} a b" });
  });

  it("parses \\@cond?then#else\\@ conditionals", () => {
    const { f, sink } = form("\\@ X > 1 ? big # small \\@ done");
    expect(sink.items).toEqual([]);
    const yenat = f.parts[0];
    expect(yenat.kind).toBe("yenat");
    if (yenat.kind === "yenat") {
      expect(yenat.then.parts[0]).toMatchObject({ kind: "text" });
      expect(yenat.else).not.toBeNull();
    }
  });

  it("parses \\@cond?then\\@ without else", () => {
    const { f, sink } = form("\\@X?yes\\@");
    expect(sink.items).toEqual([]);
    const yenat = f.parts[0];
    if (yenat.kind === "yenat") expect(yenat.else).toBeNull();
  });

  it("reports unterminated %...%", () => {
    const { sink } = form("abc %X");
    expect(sink.items.some((d) => d.code === "ERA114")).toBe(true);
  });

  it("stops at terminators by mode", () => {
    const q = form('abc"rest', "quote");
    expect(q.sc.cur).toBe('"');
    const c = form("EVENT_{X}, arg", "commaParen");
    expect(c.sc.cur).toBe(",");
    expect(c.f.parts.map((p) => p.kind)).toEqual(["text", "brace"]);
  });

  it("nests expressions inside interpolation", () => {
    const { f, sink } = form("%SUBSTRING(RESULTS, 0, X + 1)%");
    expect(sink.items).toEqual([]);
    const p = f.parts[0];
    if (p.kind === "percent") expect(p.expr.kind).toBe("funcall");
  });
});
