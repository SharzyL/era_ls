import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BLOCK_STRUCTURAL_COMMANDS } from "../../src/core/parser/blocks.js";
import { buildData, BLOCK_KEYWORDS } from "../../tree-sitter-era/scripts/gen-grammar-data.mts";

const root = fileURLToPath(new URL("../../tree-sitter-era/", import.meta.url));

describe("tree-sitter grammar sync", () => {
  it("grammar block keywords match the reference PARTIAL/TRYC set", () => {
    const grammar = [...BLOCK_KEYWORDS].map((n) => n.toUpperCase()).sort();
    const reference = [...BLOCK_STRUCTURAL_COMMANDS].sort();
    expect(grammar).toEqual(reference);
  });

  it("src/commands.json is freshly generated from the builtin tables", () => {
    const committed = JSON.parse(readFileSync(`${root}src/commands.json`, "utf8"));
    expect(committed).toEqual(buildData());
  });

  it("block keywords never appear in the generic command classes", () => {
    const data = buildData();
    const block = new Set(data.blockKeywords.map((n: string) => n.toUpperCase()));
    for (const [cls, list] of Object.entries(data.commands)) {
      for (const name of list as string[]) {
        expect(block.has(name.toUpperCase()), `${name} in ${cls} is also a block keyword`).toBe(false);
      }
    }
  });
});
