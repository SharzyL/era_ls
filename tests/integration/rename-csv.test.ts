import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeBuffer } from "../../src/core/encoding.js";

const cli = resolve(dirname(fileURLToPath(import.meta.url)), "../../dist/cli.js");

let dir: string;
const csvPath = () => join(dir, "CSV", "CFLAG.csv");
const erbPath = () => join(dir, "ERB", "main.ERB");
const renamesPath = () => join(dir, "renames.csv");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "era-rename-"));
  mkdirSync(join(dir, "CSV"), { recursive: true });
  mkdirSync(join(dir, "ERB"), { recursive: true });
  // CFLAG.csv as UTF-8 with BOM
  writeFileSync(csvPath(), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("0,優先順位\r\n1,技巧\r\n", "utf8")]));
  // main.ERB as Shift_JIS / CP932
  writeFileSync(erbPath(), iconv.encode('@F\r\n\tX = CFLAG:優先順位\r\n\tY = CHECK("優先順位")\r\n', "cp932"));
  writeFileSync(renamesPath(), "CFLAG,優先順位,priority\r\n");
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(args: string[]): { status: number; stdout: string } {
  try {
    return { status: 0, stdout: execFileSync("node", [cli, "rename-csv", dir, renamesPath(), ...args], { encoding: "utf8" }) };
  } catch (e) {
    const err = e as { status?: number; stdout?: string };
    return { status: err.status ?? -1, stdout: err.stdout ?? "" };
  }
}

describe.skipIf(!existsSync(cli))("era-ls rename-csv (built binary)", () => {
  it("dry run reports without modifying files", () => {
    const before = readFileSync(erbPath());
    const r = run([]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("CFLAG:優先順位");
    expect(r.stdout).toMatch(/dry run/i);
    expect(readFileSync(erbPath()).equals(before)).toBe(true); // unchanged
  });

  it("--apply renames the CSV row and subscript use, preserving encodings, warning on strings", () => {
    const r = run(["--apply"]);
    expect(r.status).toBe(0);

    const csv = decodeBuffer(readFileSync(csvPath()));
    expect(csv.encoding).toBe("utf8");
    expect(csv.hasBom).toBe(true);
    expect(csv.text).toContain("0,priority");
    expect(csv.text).not.toContain("優先順位");

    const erb = decodeBuffer(readFileSync(erbPath()));
    expect(erb.encoding).toBe("cp932"); // still Shift_JIS
    expect(erb.text).toContain("CFLAG:priority"); // subscript renamed
    expect(erb.text).toContain('CHECK("優先順位")'); // string literal NOT renamed (warned)
    expect(r.stdout).toMatch(/string literal/i);
  });

  it("--apply --strings also renames matching string literals", () => {
    run(["--apply", "--strings"]);
    const erb = decodeBuffer(readFileSync(erbPath()));
    expect(erb.text).toContain("CFLAG:priority");
    expect(erb.text).toContain('CHECK("priority")'); // string renamed too
    expect(erb.text).not.toContain("優先順位");
  });

  it("exits 1 and reports unknown types", () => {
    writeFileSync(renamesPath(), "NOSUCH,優先順位,x\r\n");
    const r = run([]);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/unknown type/i);
  });
});
