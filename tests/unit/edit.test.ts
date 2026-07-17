import iconv from "iconv-lite";
import { describe, expect, it } from "vitest";
import { applyEdits } from "../../src/cli/edit.js";
import { decodeBuffer, encodeText, type FileEncoding } from "../../src/core/encoding.js";
import { offsetAt } from "../../src/core/text.js";

describe("offsetAt", () => {
  it("computes offsets across CRLF / LF / CR", () => {
    const t = "ab\r\ncd\nef\rgh";
    expect(offsetAt(t, { line: 0, character: 1 })).toBe(1);
    expect(offsetAt(t, { line: 1, character: 0 })).toBe(4); // after \r\n
    expect(offsetAt(t, { line: 2, character: 1 })).toBe(8);
    expect(offsetAt(t, { line: 3, character: 0 })).toBe(10);
  });
});

describe("applyEdits", () => {
  it("applies non-overlapping edits back-to-front", () => {
    const line = "X = CFLAG:優先順位 + CFLAG:優先順位";
    const text = `@F\r\n${line}\r\n`;
    const a = line.indexOf("優先順位");
    const b = line.indexOf("優先順位", a + 1);
    const mk = (c: number) => ({ range: { start: { line: 1, character: c }, end: { line: 1, character: c + 4 } }, newText: "priority" });
    const out = applyEdits(text, [mk(a), mk(b)]);
    expect(out).toBe("@F\r\nX = CFLAG:priority + CFLAG:priority\r\n");
  });
});

describe("encodeText round-trip", () => {
  it("preserves encoding and BOM", () => {
    const cases: [FileEncoding, boolean][] = [
      ["utf8", true],
      ["utf8", false],
      ["cp932", false],
      ["utf16le", true],
      ["utf16be", true],
    ];
    for (const [enc, hasBom] of cases) {
      const original = "テスト＝１\r\nABC\r\n";
      const d = decodeBuffer(encodeText(original, enc, hasBom));
      expect({ enc, text: d.text, e: d.encoding, bom: d.hasBom }).toEqual({ enc, text: original, e: enc, bom: hasBom });
    }
  });

  it("a CP932 edit stays CP932 (no mojibake)", () => {
    const buf = iconv.encode("CFLAG:優先順位 ;コメント\r\n", "cp932");
    const d = decodeBuffer(buf);
    expect(d.encoding).toBe("cp932");
    const edited = d.text.replace("優先順位", "priority");
    const reDecoded = decodeBuffer(encodeText(edited, d.encoding, d.hasBom));
    expect(reDecoded.text).toBe("CFLAG:priority ;コメント\r\n"); // residual Japanese intact
    expect(reDecoded.encoding).toBe("cp932");
  });
});
