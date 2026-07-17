import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const cli = resolve(repo, "dist/cli.js");
const fixtures = resolve(repo, "tests/fixtures/games");

interface Run {
  status: number;
  stdout: string;
}

function runCli(args: string[]): Run {
  try {
    const stdout = execFileSync("node", [cli, ...args], { encoding: "utf8" });
    return { status: 0, stdout };
  } catch (e) {
    const err = e as { status?: number; stdout?: string };
    return { status: err.status ?? -1, stdout: err.stdout ?? "" };
  }
}

/**
 * Contract test for the built `era-ls` binary. Requires `pnpm build` first;
 * skipped otherwise so `pnpm test` stays green on a fresh checkout.
 */
describe.skipIf(!existsSync(cli))("era-ls check (built binary)", () => {
  it("exits 0 on a clean game dir", () => {
    const r = runCli(["check", resolve(fixtures, "clean")]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain("0 error(s)");
  });

  it("exits 1 and names the diagnostic on an error game dir", () => {
    const r = runCli(["check", resolve(fixtures, "errors")]);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain("ERA121");
  });

  it("exits 2 on a missing directory", () => {
    const r = runCli(["check", resolve(fixtures, "does-not-exist")]);
    expect(r.status).toBe(2);
  });

  it("emits a stable JSON schema with --format json", () => {
    const r = runCli(["check", resolve(fixtures, "errors"), "--format", "json"]);
    expect(r.status).toBe(1);
    const parsed = JSON.parse(r.stdout) as {
      files: { path: string; encoding: string; diagnostics: { code: string; severity: string; range: unknown }[] }[];
      errors: number;
      warnings: number;
    };
    expect(parsed.errors).toBe(1);
    expect(parsed.files[0].encoding).toBe("utf8");
    expect(parsed.files[0].diagnostics[0]).toMatchObject({ code: "ERA121", severity: "error" });
  });

  it("prints usage for --help", () => {
    const r = runCli(["--help"]);
    expect(r.stdout).toContain("era-ls check");
  });
});
