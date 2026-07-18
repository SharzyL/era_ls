import { describe, expect, it } from "vitest";
import { parseSource } from "../../src/core/parse.js";
import { findHover } from "../../src/server/features/hover.js";
import { ProjectIndex } from "../../src/project/index.js";

const erb = (lines: string[]) => lines.join("\r\n");
const doc = (lines: string[]) => parseSource(erb(lines)).functions[0]?.doc;

describe("function doc-comment extraction", () => {
  it("captures a single leading comment line", () => {
    expect(doc([";does a thing", "@F", "RETURN 0"])).toBe("does a thing");
  });

  it("captures a multi-line block and preserves internal breaks", () => {
    expect(doc(["; line one", "; line two", "@F"])).toBe("line one\nline two");
  });

  it("drops decorative separator lines but keeps their text", () => {
    expect(doc([";----------", ";the real doc", ";==========", "@F"])).toBe("the real doc");
  });

  it("ignores a block separated from the function by a blank line", () => {
    expect(doc(["; orphaned header", "", "@F"])).toBeUndefined();
  });

  it("does not leak a body comment onto the next function", () => {
    const fns = parseSource(erb(["@A", "; comment inside A's body", "RETURN 0", "@B"])).functions;
    expect(fns.find((f) => f.name === "A")?.doc).toBeUndefined();
    expect(fns.find((f) => f.name === "B")?.doc).toBeUndefined();
  });

  it("attaches the block only to the immediately-following function", () => {
    const fns = parseSource(erb([";doc for A", "@A", "RETURN 0", ";doc for B", "@B"])).functions;
    expect(fns.find((f) => f.name === "A")?.doc).toBe("doc for A");
    expect(fns.find((f) => f.name === "B")?.doc).toBe("doc for B");
  });

  it("treats a bare `;` as a blank line within the block, not a break", () => {
    expect(doc([";first", ";", ";second", "@F"])).toBe("first\n\nsecond");
  });
});

describe("doc comments on hover", () => {
  it("shows the doc when hovering the definition", () => {
    const index = new ProjectIndex();
    const parsed = parseSource(erb([";computes the thing", "@F", "RETURN 0"]));
    index.addFile("a.ERB", "erb", parsed);
    const h = findHover(parsed, index, { line: 1, character: 1 }); // on @F
    expect(h?.markdown).toContain("computes the thing");
    expect(h?.markdown).toContain("user function");
  });

  it("shows the callee's doc when hovering a cross-file call site", () => {
    const index = new ProjectIndex();
    const caller = parseSource(erb(["@MAIN", "CALL HELPER"]));
    const callee = parseSource(erb([";the helper's job", "@HELPER", "RETURN 0"]));
    index.addFile("main.ERB", "erb", caller);
    index.addFile("helper.ERB", "erb", callee);
    const h = findHover(caller, index, { line: 1, character: 8 }); // on HELPER
    expect(h?.markdown).toContain("the helper's job");
  });

  it("omits the doc section for an undocumented function", () => {
    const index = new ProjectIndex();
    const parsed = parseSource(erb(["@F", "RETURN 0"]));
    index.addFile("a.ERB", "erb", parsed);
    const h = findHover(parsed, index, { line: 0, character: 1 });
    expect(h?.markdown).toContain("user function");
  });
});
