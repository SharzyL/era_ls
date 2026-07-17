import { describe, expect, it } from "vitest";
import type { Diagnostic } from "../../src/core/diagnostics.js";
import { renderSnippet } from "../../src/cli/report.js";
import { stringDisplayWidth } from "../../src/core/width.js";

// Strip ANSI so assertions are on structure, not color.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching ANSI SGR codes
const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");

function diag(range: Diagnostic["range"], code: Diagnostic["code"] = "ERA112", message = "boom"): Diagnostic {
  return { code, message, range, severity: "error" };
}

describe("renderSnippet", () => {
  it("underlines an ASCII span with carets", () => {
    const lines = ["@F", "CALL FOO, 1"];
    const out = stripAnsi(renderSnippet(diag({ start: { line: 1, character: 5 }, end: { line: 1, character: 8 } }), "x.ERB", lines));
    const rows = out.split("\n");
    expect(rows[0]).toBe("error[ERA112]: boom");
    expect(rows[1]).toContain("--> x.ERB:2:6");
    expect(rows[3]).toBe("2 | CALL FOO, 1");
    expect(rows[4]).toBe("  |      ^^^");
  });

  it("aligns carets under full-width Japanese text", () => {
    const src = "PRINTL こんにちは";
    const lines = [src];
    // underline "こんにちは" (5 wide chars): UTF-16 chars 7..12
    const out = stripAnsi(renderSnippet(diag({ start: { line: 0, character: 7 }, end: { line: 0, character: 12 } }), "x.ERB", lines));
    const rows = out.split("\n");
    const caretRow = rows[4].slice(rows[4].indexOf("|") + 2);
    const srcPrefix = "PRINTL "; // 7 columns
    const spaces = caretRow.match(/^ */)?.[0].length ?? 0;
    expect(spaces).toBe(stringDisplayWidth(srcPrefix));
    expect(caretRow.trimStart()).toBe("^".repeat(stringDisplayWidth("こんにちは")));
  });

  it("preserves tabs in the prefix for alignment", () => {
    const src = "\t\tIF X";
    const out = stripAnsi(renderSnippet(diag({ start: { line: 0, character: 2 }, end: { line: 0, character: 4 } }), "x.ERB", [src]));
    const caretRow = out.split("\n")[4];
    const afterBar = caretRow.slice(caretRow.indexOf("|") + 2);
    expect(afterBar).toBe("\t\t^^");
  });

  it("renders a single caret for a zero-width range", () => {
    const out = stripAnsi(renderSnippet(diag({ start: { line: 0, character: 3 }, end: { line: 0, character: 3 } }), "x.ERB", ["ABCDE"]));
    expect(out.split("\n")[4]).toBe("  |    ^");
  });

  it("marks multi-line ranges with an ellipsis", () => {
    const out = stripAnsi(renderSnippet(diag({ start: { line: 0, character: 0 }, end: { line: 2, character: 1 } }), "x.ERB", ["{", "A", "}"]));
    expect(out.split("\n")[4]).toContain("...");
  });
});
