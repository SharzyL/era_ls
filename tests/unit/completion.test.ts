import { CompletionItemKind } from "vscode-languageserver-types";
import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/core/parse.js";
import { completionContext, computeCompletions } from "../../src/server/features/completion.js";
import { parseNameCsv } from "../../src/project/csv.js";
import { ProjectIndex } from "../../src/project/index.js";

describe("completionContext", () => {
  it("detects line start (command position)", () => {
    expect(completionContext("\tPRIN")).toMatchObject({ kind: "lineStart", fragment: "PRIN" });
    expect(completionContext("   ")).toMatchObject({ kind: "lineStart", fragment: "" });
  });

  it("detects a CALL target position", () => {
    expect(completionContext("\tCALL HEL")).toMatchObject({ kind: "callTarget", fragment: "HEL" });
    expect(completionContext("TRYCALL ")).toMatchObject({ kind: "callTarget", fragment: "" });
  });

  it("detects a CSV subscript and its base variable", () => {
    expect(completionContext("X = CFLAG:優")).toMatchObject({ kind: "csvSub", base: "CFLAG", fragment: "優" });
    expect(completionContext("X = CFLAG:TARGET:")).toMatchObject({ kind: "csvSub", base: "CFLAG", fragment: "" });
  });

  it("falls back to expression context", () => {
    expect(completionContext("X = 1 + ")).toMatchObject({ kind: "expr" });
    expect(completionContext("X = ABL:")).toMatchObject({ kind: "csvSub", base: "ABL" });
  });
});

function idx() {
  const index = new ProjectIndex();
  index.addFile("a.ERB", "erb", parseSource("@HELPER, ARG\nRETURN 0\n@HELP_ME\nRETURN 0"));
  index.addCsv("CFLAG.csv", parseNameCsv("0,優先順位\r\n1,技巧\r\n"));
  return index;
}

describe("computeCompletions", () => {
  it("offers commands at line start", () => {
    const items = computeCompletions("\tPRINTL", 7, idx(), []);
    const labels = items.map((i) => i.label);
    expect(labels).toContain("PRINTL");
    expect(labels).toContain("PRINTFORM");
    expect(items.find((i) => i.label === "PRINTL")?.kind).toBe(CompletionItemKind.Keyword);
  });

  it("offers user functions after CALL", () => {
    const items = computeCompletions("\tCALL HEL", 9, idx(), []);
    const labels = items.map((i) => i.label);
    expect(labels).toContain("HELPER");
    expect(labels).toContain("HELP_ME");
    expect(labels).not.toContain("PRINTL"); // not commands here
  });

  it("offers CSV names after VAR:", () => {
    const items = computeCompletions("\tX = CFLAG:", 11, idx(), []);
    const item = items.find((i) => i.label === "優先順位");
    expect(item?.kind).toBe(CompletionItemKind.EnumMember);
    expect(item?.detail).toContain("0");
    expect(items.map((i) => i.label)).toContain("技巧");
  });

  it("offers builtins, locals, and functions in expression context", () => {
    const items = computeCompletions("\tX = ", 5, idx(), ["MYLOCAL"]);
    const labels = new Set(items.map((i) => i.label));
    expect(labels.has("RAND")).toBe(true); // builtin method
    expect(labels.has("CFLAG")).toBe(true); // builtin variable
    expect(labels.has("MYLOCAL")).toBe(true); // local
    expect(labels.has("HELPER")).toBe(true); // user function
  });
});
