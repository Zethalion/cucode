import { describe, expect, test } from "bun:test";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const NL = String.fromCharCode(10);
const WEB_MODULE = join(import.meta.dir, "..", "src", "plugins", "web.ts");

// The web module binds config at import time, so every case runs in a child
// process with its own CUCODE_HOME: the suite never touches real config.
async function runWebChild(lines: string[]): Promise<Record<string, unknown>> {
  const home = mkdtempSync(join(tmpdir(), "cucode-web-"));
  const homeWin = execSync("cygpath -w " + home, { encoding: "utf8" }).trim();
  const boot = [
    "import { startWebServer } from " + JSON.stringify(WEB_MODULE) + ";",
    "const srv = startWebServer({ port: 0, open: false });",
    "const base = 'http://127.0.0.1:' + srv.port;",
  ];
  const script = boot.concat(lines, ["process.exit(0);"]).join(NL);
  const file = join(home, "child.ts");
  writeFileSync(file, script);
  const proc = Bun.spawn(["bun", "run", file], {
    env: { ...process.env, CUCODE_HOME: homeWin, CUCODE_WEB_PORT: "0" },
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = await new Response(proc.stdout).text();
  const err = await new Response(proc.stderr).text();
  const code = await proc.exited;
  rmSync(home, { recursive: true, force: true });
  if (code !== 0) throw new Error("child exit " + code + ": " + err.slice(0, 300));
  return JSON.parse(out.trim().split(NL).pop() ?? "");
}

function post(path: string, body: string): string {
  return (
    "await fetch(base + '" + path + "', { method: 'POST', " +
    "headers: { 'content-type': 'application/json' }, " +
    "body: JSON.stringify(" + body + ") });"
  );
}

describe("web server", () => {
  test("serves the app shell with the TUI palette", async () => {
    const r = await runWebChild([
      "const res = await fetch(base + '/');",
      "const html = await res.text();",
      "console.log(JSON.stringify({ status: res.status,",
      "  doctype: html.startsWith('<!doctype html>'),",
      "  brand: html.includes('--brand:#ff00d7'),",
      "  panel: html.includes('--panel:#00005f'),",
      "  composer: html.includes(\"id='input'\"), }));",
    ]);
    expect(r).toEqual({
      status: 200,
      doctype: true,
      brand: true,
      panel: true,
      composer: true,
    });
  }, 30000);

  test("config edits persist to CUCODE_HOME config.json; key stays masked", async () => {
    const r = await runWebChild([
      post("/api/config", "{ apiKey: 'sk-test-123456' }"),
      post("/api/config", "{ maxRetries: 7 }"),
      "const shown = await (await fetch(base + '/api/config')).json();",
      "const onDisk = await Bun.file(Bun.env.CUCODE_HOME + '/.cucode/config.json').json();",
      "console.log(JSON.stringify({",
      "  keyMasked: shown.apiKey !== 'sk-test-123456',",
      "  maxRetries: shown.maxRetries,",
      "  fileKey: onDisk.apiKey, fileMax: onDisk.maxRetries, }));",
    ]);
    expect(r.keyMasked).toBe(true);
    expect(r.maxRetries).toBe(7);
    expect(r.fileKey).toBe("sk-test-123456");
    expect(r.fileMax).toBe(7);
  }, 30000);

  test("local commands render into the shared transcript", async () => {
    const r = await runWebChild([
      post("/api/prompt", "{ text: '/help' }"),
      "const t = await (await fetch(base + '/api/transcript')).json();",
      post("/api/prompt", "{ text: '/undo' }"),
      "const u = await (await fetch(base + '/api/transcript')).json();",
      "console.log(JSON.stringify({",
      "  help: t.html.includes('web commands'),",
      "  undoEmpty: u.html.includes('Nothing to undo'), }));",
    ]);
    expect(r).toEqual({ help: true, undoEmpty: true });
  }, 30000);
});

describe("turn lock", () => {
  test("a failed turn releases the busy lock", async () => {
    // Fresh home points at a dead provider: the turn cannot succeed, so this
    // exercises the finally-path lock release, the bug that once left the
    // whole UI permanently busy after a single failed round.
    const r = await runWebChild([
      post("/api/config", "{ providerUrl: 'http://127.0.0.1:9/v1' }"),
      post("/api/prompt", "{ text: 'hello' }"),
      "let accepted = false;",
      "for (let i = 0; i < 45; i++) {",
      "  const res = await fetch(base + '/api/prompt', { method: 'POST',",
      "    headers: { 'content-type': 'application/json' },",
      "    body: JSON.stringify({ text: '/help' }) });",
      "  const body = await res.json();",
      "  if (body.command) { accepted = true; break; }",
      "  await Bun.sleep(1000);",
      "}",
      "const t = await (await fetch(base + '/api/transcript')).json();",
      "console.log(JSON.stringify({ accepted, failed: t.html.includes('Turn failed') }));",
    ]);
    expect(r).toEqual({ accepted: true, failed: true });
  }, 120000);
});
