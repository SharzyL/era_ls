import { describe, expect, it } from "vitest";
import { LogicalLine, normalizeName, splitPhysicalLines } from "../../src/core/text.js";

describe("splitPhysicalLines", () => {
  it("splits CRLF / LF / CR", () => {
    const lines = splitPhysicalLines("a\r\nb\nc\rd");
    expect(lines.map((l) => l.text)).toEqual(["a", "b", "c", "d"]);
    expect(lines.map((l) => l.line)).toEqual([0, 1, 2, 3]);
  });

  it("keeps a trailing empty line", () => {
    const lines = splitPhysicalLines("a\r\n");
    expect(lines.map((l) => l.text)).toEqual(["a", ""]);
  });
});

describe("LogicalLine", () => {
  it("maps offsets on a simple line", () => {
    const ll = LogicalLine.fromPhysical({ line: 5, text: "PRINTL テスト" });
    expect(ll.posAt(0)).toEqual({ line: 5, character: 0 });
    expect(ll.posAt(7)).toEqual({ line: 5, character: 7 });
  });

  it("maps offsets across concatenated lines", () => {
    const ll = LogicalLine.concatenated([
      { line: 2, text: "CALL FOO," },
      { line: 3, text: "1, 2" },
    ]);
    expect(ll.text).toBe("CALL FOO, 1, 2");
    // offset 10 is the start of "1", which lives on physical line 3, col 0
    expect(ll.posAt(10)).toEqual({ line: 3, character: 0 });
    expect(ll.posAt(5)).toEqual({ line: 2, character: 5 });
    // the synthetic joining space maps to the end of the first line
    expect(ll.posAt(9).line).toBe(2);
  });
});

describe("normalizeName", () => {
  it("uppercases ASCII and leaves Japanese intact", () => {
    expect(normalizeName("printForm")).toBe("PRINTFORM");
    expect(normalizeName("優先順位")).toBe("優先順位");
  });
});
