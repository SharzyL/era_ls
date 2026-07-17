import { describe, expect, it } from "vitest";
import iconv from "iconv-lite";
import { decodeBuffer, detectEol } from "../../src/core/encoding.js";

const JP = "@関数宣言\r\nPRINTL こんにちは、世界\r\n";

describe("decodeBuffer", () => {
  it("decodes UTF-8 with BOM", () => {
    const buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(JP, "utf8")]);
    const d = decodeBuffer(buf);
    expect(d.encoding).toBe("utf8");
    expect(d.hasBom).toBe(true);
    expect(d.text).toBe(JP);
    expect(d.eol).toBe("crlf");
  });

  it("decodes UTF-16LE with BOM", () => {
    const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(JP, "utf16le")]);
    const d = decodeBuffer(buf);
    expect(d.encoding).toBe("utf16le");
    expect(d.hasBom).toBe(true);
    expect(d.text).toBe(JP);
  });

  it("decodes UTF-16BE with BOM", () => {
    const buf = Buffer.concat([Buffer.from([0xfe, 0xff]), iconv.encode(JP, "utf16-be")]);
    const d = decodeBuffer(buf);
    expect(d.encoding).toBe("utf16be");
    expect(d.text).toBe(JP);
  });

  it("decodes BOM-less valid UTF-8", () => {
    const d = decodeBuffer(Buffer.from(JP, "utf8"));
    expect(d.encoding).toBe("utf8");
    expect(d.hasBom).toBe(false);
    expect(d.text).toBe(JP);
  });

  it("falls back to CP932 for Shift_JIS bytes", () => {
    const d = decodeBuffer(iconv.encode(JP, "cp932"));
    expect(d.encoding).toBe("cp932");
    expect(d.text).toBe(JP);
  });

  it("treats pure ASCII as UTF-8", () => {
    const d = decodeBuffer(Buffer.from("PRINTL hello\n"));
    expect(d.encoding).toBe("utf8");
    expect(d.eol).toBe("lf");
  });

  it("never throws on malformed sequences", () => {
    const d = decodeBuffer(Buffer.from([0xff, 0xff, 0x80, 0x00, 0x41]));
    expect(typeof d.text).toBe("string");
    expect(d.encoding).toBe("cp932");
  });

  it("handles an empty buffer", () => {
    const d = decodeBuffer(Buffer.alloc(0));
    expect(d.text).toBe("");
    expect(d.eol).toBe("none");
  });
});

describe("detectEol", () => {
  it("detects mixed line endings", () => {
    expect(detectEol("a\r\nb\nc")).toBe("mixed");
    expect(detectEol("a\rb")).toBe("cr");
    expect(detectEol("abc")).toBe("none");
  });
});
