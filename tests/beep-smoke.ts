/**
 * Smoke test: a bell character in model/tool text must not beep the terminal.
 *
 * The model's reply carries a literal \x07 (BEL). Before the fix it reached
 * the screen on every live redraw and again in the exit transcript dump
 * (after leaving the alt screen), so Windows Terminal rang once per paint.
 * Entry text is now control-stripped at render time. This test streams the
 * bell reply, quits, and asserts the pty stream contains no stray BEL: the
 * only legal BEL is the OSC title terminator written by the runtime itself.
 *
 * Run: bun tests/beep-smoke.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PORT = 43261;
const encoder = new TextEncoder();

function sse(lines: string[]): Response {
  return new Response(encoder.encode(lines.join("\n") + "\n"), {
    headers: { "content-type": "text/event-stream" },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("x", { status: 404 });
    await req.json();
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"output with bell:\\u0007 done"}}]}',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}',
      "data: [DONE]",
    ]);
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-beep-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-beep-profile-"));

let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: { name: string; pass: boolean }[] = [];
function check(name: string, pass: boolean): void {
  results.push({ name, pass });
  console.log(`${pass ? "✓" : "✗"} ${name}`);
}

// A BEL is legal only as an OSC string terminator: an OSC-STRING ("\x1b]")
// opener must precede it with no intervening BEL or ST ("\x1b\\").
function strayBels(text: string): number {
  let inOsc = false;
  let stray = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (!inOsc) {
      if (ch === "\x1b" && text[i + 1] === "]") { inOsc = true; i += 1; continue; }
      if (ch === "\x07") stray += 1;
      continue;
    }
    if (ch === "\x07" || (ch === "\x1b" && text[i + 1] === "\\")) inOsc = false;
  }
  return stray;
}

try {
  await wait(1200);
  proc.terminal!.write("say something\r");
  await wait(1500); // reply streamed and drawn
  check("bell reply drawn", output.includes("output with bell"));
  check("no stray BEL during session", strayBels(output) === 0);

  proc.terminal!.write("/quit\r");
  await proc.exited;
  await wait(200);

  const altExit = output.indexOf("\x1b[?1049l");
  check("left alt screen on quit", altExit >= 0);
  check("exit dump reprinted transcript", output.includes("session saved"));
  check("no stray BEL after alt exit", strayBels(output.slice(altExit)) === 0);
  check("no stray BEL anywhere", strayBels(output) === 0);
} finally {
  await wait(100);
  try { proc.kill(); } catch {}
  server.stop(true);
  rmSync(workspace, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
