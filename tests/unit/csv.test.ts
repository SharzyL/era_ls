import { describe, expect, it } from "vitest";
import { parseNameCsv, parseVariableSizeCsv } from "../../src/project/csv.js";

const nameIndex = (rows: ReturnType<typeof parseNameCsv>) => rows.map((r) => ({ index: r.index, name: r.name }));

describe("parseNameCsv", () => {
  it("parses index,name rows and ignores comments/blank/junk", () => {
    const text = [
      ";このファイルはコメント", // full-line comment
      "0,オペラ用,\t\t;末尾コメント", // trailing tab + ; comment column
      "1,助手可能", // no comment column
      "", // blank
      "2,オトコ,\t;コメント",
      "notanumber,skip", // non-integer index → skipped
      "10,行動;inline", // ; inside the name field → truncated
    ].join("\r\n");
    const rows = parseNameCsv(text);
    expect(nameIndex(rows)).toEqual([
      { index: 0, name: "オペラ用" },
      { index: 1, name: "助手可能" },
      { index: 2, name: "オトコ" },
      { index: 10, name: "行動" },
    ]);
  });

  it("records the name's position for go-to-definition", () => {
    const rows = parseNameCsv("0,優先順位\r\n1,技巧,\t;c\r\n");
    // "0," is 2 chars, so 優先順位 starts at column 2 on line 0
    expect(rows[0].range).toEqual({ start: { line: 0, character: 2 }, end: { line: 0, character: 6 } });
    expect(rows[1].range).toEqual({ start: { line: 1, character: 2 }, end: { line: 1, character: 4 } });
  });

  it("strips a UTF-8 BOM already handled by decode (defensive)", () => {
    const rows = parseNameCsv("﻿0,あ\r\n1,い\r\n");
    expect(nameIndex(rows)).toEqual([
      { index: 0, name: "あ" },
      { index: 1, name: "い" },
    ]);
  });

  it("tolerates extra whitespace around fields", () => {
    const rows = parseNameCsv("  3 , 技巧 \r\n");
    expect(nameIndex(rows)).toEqual([{ index: 3, name: "技巧" }]);
  });

  it("skips rows with an empty name", () => {
    expect(parseNameCsv("5,\r\n6,,;c\r\n")).toEqual([]);
  });
});

describe("parseVariableSizeCsv", () => {
  it("parses VARNAME,size[,size...] rows", () => {
    const text = [";comment", "CFLAG,200", "TCVAR,100,50", "bad", ""].join("\r\n");
    expect(parseVariableSizeCsv(text)).toEqual([
      { name: "CFLAG", sizes: [200] },
      { name: "TCVAR", sizes: [100, 50] },
    ]);
  });
});
