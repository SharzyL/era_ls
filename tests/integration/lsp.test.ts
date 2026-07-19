import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, "../..");
const cli = resolve(repo, "dist/cli.js");
const gameDir = resolve(repo, "tests/fixtures/games/lsp");
const mainUri = pathToFileURL(resolve(gameDir, "ERB/main.ERB")).toString();
const helperPath = resolve(gameDir, "ERB/helper.ERB");
const dispatchUri = pathToFileURL(resolve(gameDir, "ERB/dispatch.ERB")).toString();

/** Minimal LSP client over stdio: Content-Length framing + JSON-RPC. */
class LspClient {
  private buf = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, (msg: any) => void>();
  private notifications: any[] = [];
  private waiters: { predicate: (m: any) => boolean; resolve: (m: any) => void }[] = [];

  constructor(private readonly proc: ChildProcessWithoutNullStreams) {
    proc.stdout.on("data", (chunk: Buffer) => this.onData(chunk));
  }

  private onData(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const headerEnd = this.buf.indexOf("\r\n\r\n");
      if (headerEnd === -1) return;
      const header = this.buf.subarray(0, headerEnd).toString("ascii");
      const m = /content-length:\s*(\d+)/i.exec(header);
      if (!m) return;
      const len = Number(m[1]);
      const start = headerEnd + 4;
      if (this.buf.length < start + len) return;
      const body = this.buf.subarray(start, start + len).toString("utf8");
      this.buf = this.buf.subarray(start + len);
      this.dispatch(JSON.parse(body));
    }
  }

  /** Answers server→client requests (e.g. window/showMessageRequest). */
  onServerRequest: ((msg: any) => unknown) | null = null;

  private dispatch(msg: any): void {
    if (msg.id !== undefined && this.pending.has(msg.id)) {
      this.pending.get(msg.id)?.(msg);
      this.pending.delete(msg.id);
      return;
    }
    if (msg.method && msg.id !== undefined) {
      // A request from the server; reply so it doesn't block.
      this.notifications.push(msg);
      const result = this.onServerRequest ? this.onServerRequest(msg) : null;
      this.send({ jsonrpc: "2.0", id: msg.id, result });
      return;
    }
    if (msg.method) {
      this.notifications.push(msg);
      for (const w of [...this.waiters]) {
        if (w.predicate(msg)) {
          this.waiters.splice(this.waiters.indexOf(w), 1);
          w.resolve(msg);
        }
      }
    }
  }

  private send(msg: object): void {
    const body = Buffer.from(JSON.stringify(msg), "utf8");
    this.proc.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    this.proc.stdin.write(body);
  }

  request(method: string, params: unknown): Promise<any> {
    const id = this.nextId++;
    return new Promise((res) => {
      this.pending.set(id, (msg) => res(msg.result));
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  /** Resolve the whole JSON-RPC message so `error` responses can be inspected. */
  requestFull(method: string, params: unknown): Promise<any> {
    const id = this.nextId++;
    return new Promise((res) => {
      this.pending.set(id, (msg) => res(msg));
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  waitFor(predicate: (m: any) => boolean, timeoutMs = 5000): Promise<any> {
    const existing = this.notifications.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((res, rej) => {
      const timer = setTimeout(() => rej(new Error("timeout waiting for notification")), timeoutMs);
      this.waiters.push({
        predicate,
        resolve: (m) => {
          clearTimeout(timer);
          res(m);
        },
      });
    });
  }
}

describe.skipIf(!existsSync(cli))("era-ls lsp (stdio JSON-RPC)", () => {
  let proc: ChildProcessWithoutNullStreams;
  let client: LspClient;

  beforeAll(async () => {
    proc = spawn("node", [cli, "lsp"], { stdio: ["pipe", "pipe", "pipe"] });
    client = new LspClient(proc);
    const init = await client.request("initialize", {
      processId: process.pid,
      rootUri: pathToFileURL(gameDir).toString(),
      capabilities: {},
    });
    expect(init.capabilities.definitionProvider).toBe(true);
    expect(init.capabilities.documentSymbolProvider).toBe(true);
    expect(init.capabilities.hoverProvider).toBe(true);
    expect(init.capabilities.referencesProvider).toBe(true);
    expect(init.capabilities.completionProvider).toBeTruthy();
    expect(init.capabilities.semanticTokensProvider).toBeTruthy();
    expect(init.capabilities.renameProvider).toBeTruthy();
    client.notify("initialized", {});
  });

  afterAll(() => proc?.kill());

  it("publishes cross-file diagnostics on didOpen", async () => {
    client.notify("textDocument/didOpen", {
      textDocument: {
        uri: mainUri,
        languageId: "erb",
        version: 1,
        text: "﻿@MAIN\r\n\tCALL HELPER, 1\r\n\tCALL GHOST\r\n\t$TOP\r\n\tGOTO TOP\r\n",
      },
    });
    const note = await client.waitFor((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === mainUri);
    const codes = note.params.diagnostics.map((d: any) => d.code);
    expect(codes).toContain("ERA200"); // CALL GHOST — undefined
    expect(note.params.diagnostics.find((d: any) => d.code === "ERA200").message).toMatch(/GHOST/);
    // HELPER is defined in helper.ERB, so it must NOT be flagged.
    expect(note.params.diagnostics.every((d: any) => !/HELPER/.test(d.message))).toBe(true);
  });

  it("resolves go-to-definition across files (CALL HELPER)", async () => {
    const defs = await client.request("textDocument/definition", {
      textDocument: { uri: mainUri },
      position: { line: 1, character: 8 }, // inside HELPER
    });
    expect(defs).toHaveLength(1);
    expect(fileURLToPath(defs[0].uri)).toBe(helperPath);
    expect(defs[0].range.start.line).toBe(0);
  });

  it("returns document symbols", async () => {
    const syms = await client.request("textDocument/documentSymbol", { textDocument: { uri: mainUri } });
    expect(syms.map((s: any) => s.name)).toContain("MAIN");
    const main = syms.find((s: any) => s.name === "MAIN");
    expect(main.children.map((c: any) => c.name)).toContain("$TOP");
  });

  it("answers workspace symbol queries", async () => {
    const syms = await client.request("workspace/symbol", { query: "help" });
    expect(syms.map((s: any) => s.name)).toContain("HELPER");
  });

  it("completes function names after CALL", async () => {
    const items = await client.request("textDocument/completion", {
      textDocument: { uri: mainUri },
      position: { line: 1, character: 7 }, // just after "CALL H"
    });
    const list = Array.isArray(items) ? items : items.items;
    expect(list.map((i: any) => i.label)).toContain("HELPER");
  });

  it("provides hover on a CALL target", async () => {
    const hover = await client.request("textDocument/hover", {
      textDocument: { uri: mainUri },
      position: { line: 1, character: 8 },
    });
    expect(hover.contents.value).toContain("user function");
  });

  it("finds references to a function", async () => {
    const refs = await client.request("textDocument/references", {
      textDocument: { uri: mainUri },
      position: { line: 1, character: 8 }, // CALL HELPER site
      context: { includeDeclaration: false },
    });
    expect(refs.length).toBeGreaterThanOrEqual(1);
    expect(refs.some((r: any) => fileURLToPath(r.uri).endsWith("main.ERB"))).toBe(true);
  });

  it("prepareRename allows a function, explains a blocked command keyword", async () => {
    const onFn = await client.requestFull("textDocument/prepareRename", {
      textDocument: { uri: mainUri },
      position: { line: 1, character: 8 }, // HELPER
    });
    expect(onFn.result).toBeTruthy();
    expect(onFn.error).toBeUndefined();
    const onKeyword = await client.requestFull("textDocument/prepareRename", {
      textDocument: { uri: mainUri },
      position: { line: 1, character: 2 }, // the CALL keyword
    });
    expect(onKeyword.error).toBeTruthy();
    expect(onKeyword.error.message).toContain("builtin");
  });

  it("renames a function across files", async () => {
    const edit = await client.request("textDocument/rename", {
      textDocument: { uri: mainUri },
      position: { line: 1, character: 8 }, // HELPER call site
      newName: "ASSISTANT",
    });
    const uris = Object.keys(edit.changes);
    expect(uris.some((u: string) => fileURLToPath(u).endsWith("main.ERB"))).toBe(true);
    expect(uris.some((u: string) => fileURLToPath(u).endsWith("helper.ERB"))).toBe(true);
    const all = Object.values(edit.changes).flat() as any[];
    expect(all.every((e) => e.newText === "ASSISTANT")).toBe(true);
  });

  it("produces semantic tokens", async () => {
    const result = await client.request("textDocument/semanticTokens/full", {
      textDocument: { uri: mainUri },
    });
    // data is a flat [deltaLine, deltaChar, len, type, mods] * N array
    expect(Array.isArray(result.data)).toBe(true);
    expect(result.data.length).toBeGreaterThan(0);
    expect(result.data.length % 5).toBe(0);
  });

  it("jumps from a dispatch call string to the CASE branch, and back to callers", async () => {
    client.notify("textDocument/didOpen", {
      textDocument: {
        uri: dispatchUri,
        languageId: "era",
        version: 1,
        text: '@KIND(ARGS)\r\n#FUNCTION\r\nSELECTCASE ARGS\r\nCASE "alpha"\r\nRETURNF 1\r\nCASE "beta"\r\nRETURNF 2\r\nENDSELECT\r\n\r\n@CALLER\r\nX = KIND("alpha")\r\n',
      },
    });
    await client.waitFor((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === dispatchUri);

    // gd on "alpha" in KIND("alpha") (line 10) -> CASE "alpha" (line 3)
    const defs = await client.request("textDocument/definition", {
      textDocument: { uri: dispatchUri },
      position: { line: 10, character: 11 },
    });
    expect(defs).toHaveLength(1);
    expect(defs[0].range.start.line).toBe(3);

    // references on the CASE "alpha" key (line 3) -> the caller
    const refs = await client.request("textDocument/references", {
      textDocument: { uri: dispatchUri },
      position: { line: 3, character: 6 },
      context: { includeDeclaration: false },
    });
    expect(refs.length).toBe(1);
    expect(refs[0].range.start.line).toBe(10);
  });

  it("confirms before force-renaming an unsafe dispatch key (cancel vs rename anyway)", async () => {
    const uri = pathToFileURL(resolve(gameDir, "ERB/dispatch_unsafe.ERB")).toString();
    client.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "era",
        version: 1,
        text:
          '@DKEY(ARGS)\r\n#FUNCTION\r\nSELECTCASE ARGS\r\nCASE "alpha"\r\nRETURNF 1\r\nENDSELECT\r\n\r\n' +
          '@DKEY_CALLER\r\nX = DKEY("alpha")\r\nY = DKEY(Z)\r\n',
      },
    });
    await client.waitFor((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === uri);

    // prepareRename allows the key (the confirm happens at rename).
    const pre = await client.requestFull("textDocument/prepareRename", {
      textDocument: { uri },
      position: { line: 3, character: 6 }, // inside CASE "alpha"
    });
    expect(pre.error).toBeUndefined();
    expect(pre.result.placeholder).toBe("alpha");

    // Capture the confirm prompt and answer "Cancel" → no edit.
    let prompt = "";
    client.onServerRequest = (m) => {
      if (m.method === "window/showMessageRequest") {
        prompt = m.params.message;
        return null; // dismissed / cancelled
      }
      return null;
    };
    const cancelled = await client.request("textDocument/rename", {
      textDocument: { uri },
      position: { line: 3, character: 6 },
      newName: "first",
    });
    expect(cancelled).toBeNull();
    expect(prompt).toContain("alpha");
    expect(prompt).toContain("DKEY(Z)"); // cites the concrete offending call
    expect(prompt).toContain("Rename anyway?");

    // Now answer "Rename anyway" → the findable sites are renamed.
    client.onServerRequest = (m) => (m.method === "window/showMessageRequest" ? { title: "Rename anyway" } : null);
    const forced = await client.request("textDocument/rename", {
      textDocument: { uri },
      position: { line: 3, character: 6 },
      newName: "first",
    });
    const edits = forced.changes[uri];
    expect(edits).toHaveLength(2); // CASE "alpha" + the literal KIND("alpha") caller (not KIND(Z))
    expect(edits.every((e: any) => e.newText === "first")).toBe(true);
  });

  it("renames a safe dispatch key in place (CASE + literal callers, quotes kept)", async () => {
    const uri = pathToFileURL(resolve(gameDir, "ERB/dispatch_safe.ERB")).toString();
    client.notify("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId: "era",
        version: 1,
        text: '@PICK(ARGS)\r\n#FUNCTION\r\nSELECTCASE ARGS\r\nCASE "alpha"\r\nRETURNF 1\r\nENDSELECT\r\n\r\n@PICK_CALLER\r\nX = PICK("alpha")\r\n',
      },
    });
    await client.waitFor((m) => m.method === "textDocument/publishDiagnostics" && m.params.uri === uri);

    // prepareRename offers the key (unquoted) as the placeholder — no error.
    const pre = await client.requestFull("textDocument/prepareRename", {
      textDocument: { uri },
      position: { line: 3, character: 7 }, // inside CASE "alpha"
    });
    expect(pre.error).toBeUndefined();
    expect(pre.result.placeholder).toBe("alpha");

    const edit = await client.request("textDocument/rename", {
      textDocument: { uri },
      position: { line: 3, character: 7 },
      newName: "first",
    });
    const edits = edit.changes[uri];
    expect(edits).toHaveLength(2); // CASE "alpha" + the PICK("alpha") caller
    expect(edits.every((e: any) => e.newText === "first")).toBe(true); // inner text only, no quotes
    expect(edits.some((e: any) => e.range.start.line === 3)).toBe(true); // the CASE branch
    expect(edits.some((e: any) => e.range.start.line === 8)).toBe(true); // the caller
  });
});
