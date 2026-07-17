import iconv from "iconv-lite";

export type FileEncoding = "utf8" | "utf16le" | "utf16be" | "cp932";
export type Eol = "crlf" | "lf" | "cr" | "mixed" | "none";

export interface DecodedFile {
  text: string;
  encoding: FileEncoding;
  hasBom: boolean;
  eol: Eol;
}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/**
 * Deterministic decode for ERB/CSV/ERH files:
 * BOM sniff -> strict UTF-8 validation -> CP932 fallback.
 * Never throws; CP932 is decoded leniently as the last resort.
 */
export function decodeBuffer(buf: Buffer): DecodedFile {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return withEol(buf.subarray(3).toString("utf8"), "utf8", true);
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return withEol(buf.subarray(2).toString("utf16le"), "utf16le", true);
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return withEol(iconv.decode(buf.subarray(2), "utf16-be"), "utf16be", true);
  }
  try {
    return withEol(strictUtf8.decode(buf), "utf8", false);
  } catch {
    return withEol(iconv.decode(buf, "cp932"), "cp932", false);
  }
}

/** Re-encode text in a given encoding, re-adding a BOM when the original had one. */
export function encodeText(text: string, encoding: FileEncoding, hasBom: boolean): Buffer {
  switch (encoding) {
    case "utf8": {
      const body = Buffer.from(text, "utf8");
      return hasBom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), body]) : body;
    }
    case "utf16le": {
      const body = Buffer.from(text, "utf16le");
      return hasBom ? Buffer.concat([Buffer.from([0xff, 0xfe]), body]) : body;
    }
    case "utf16be": {
      const body = iconv.encode(text, "utf16-be");
      return hasBom ? Buffer.concat([Buffer.from([0xfe, 0xff]), body]) : body;
    }
    default:
      return iconv.encode(text, "cp932");
  }
}

export function detectEol(text: string): Eol {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 13) {
      if (text.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else {
        cr++;
      }
    } else if (c === 10) {
      lf++;
    }
  }
  const kinds = (crlf ? 1 : 0) + (lf ? 1 : 0) + (cr ? 1 : 0);
  if (kinds === 0) return "none";
  if (kinds > 1) return "mixed";
  if (crlf) return "crlf";
  if (lf) return "lf";
  return "cr";
}

function withEol(text: string, encoding: FileEncoding, hasBom: boolean): DecodedFile {
  return { text, encoding, hasBom, eol: detectEol(text) };
}
