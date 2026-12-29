// Background-job monitor smoke: while a shell job runs in a tab, the
// session tab itself advertises it (spinner + ·$N) and, when that tab is
// open, a live strip above the input shows the job's last output line.
// When the job finishes the strip disappears and the result lands in chat.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43285;
let requestCount = 0;

function sse(lines: string[]): Response {
  return new Response(encoder.encode(lines.join("\n") + "\n"), {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("You title coding-agent sessions")) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"slow ticks"}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        "data: [DONE]\n",
      ]);
    }
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(encoder.encode('{"choices":[{"message":{"content":"ok"}}]}'), {
        headers: { "content-type": "application/json" },
      });
    }
    requestCount += 1;
    if (requestCount === 1) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"shell","arguments":"{\\"command\\":\\"for i in 1 2 3 4 5 6 7 8; do echo tick-$i; sleep 0.4; done\\"}"}}]}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
        "data: [DONE]\n",
      ]);
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"saw the ticks"}}]}',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}',
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-jobmon-profile-"));
let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_SHELL: "bash",
    CUCODE_SHELL_GRACE: "800",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
  stdout: "ignore",
  stderr: "ignore",
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const waitFor = async (fn: () => boolean, ms = 8000): Promise<boolean> => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await wait(150);
  }
  return fn();
};
const results: string[] = [];
const check = (name: string, pass: boolean) => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) process.exitCode = 1;
};

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
proc.terminal!.write("run the slow thing\r");

// Grace is 800ms; the job keeps printing ticks for ~3.2s total. Poll until
// the tab advertises and the live strip shows a tick, rather than relying on
// a fixed sample window whose timing varies with startup/rendering latency.
await waitFor(() =>
  clean(output).includes("·$1") &&
  /\$ shell \d+ ·/.test(clean(output)) &&
  clean(output).includes("↳ tick-"),
  10000);
const during = clean(output);
check("session tab advertises the running job", during.includes("·$1"));
check("live monitor strip painted", /\$ shell \d+ ·/.test(during));
check("strip shows live output tail", during.includes("↳ tick-"));

// Wait for the job result and the delivery turn to land before forcing a
// full redraw. A terminal resize makes drawNow emit "\x1b[2J" and every row,
// so the bytes after the last clear ARE the current screen.
await waitFor(() => {
  const c = clean(output);
  // tick-8 proves the job actually finished; the tool label "[shell" alone
  // appears when the job starts and would force the resize far too early.
  return c.includes("tick-8") && c.includes("[shell") && c.includes("saw the ticks");
}, 15000);

// Poll the actual current screen: a resize forces drawNow's full-redraw path
// ("\x1b[2J" + every row), so bytes after the last clear ARE the current
// screen. Alternate row counts so each probe triggers a fresh full redraw
// until the finished job has retired its strip and tab indicator.
let screen = "";
let redraw = -1;
for (let attempt = 0; attempt < 30; attempt += 1) {
  proc.terminal!.resize(99, 30 + (attempt % 2));
  await wait(350);
  redraw = output.lastIndexOf("\x1b[2J");
  screen = clean(output.slice(redraw));
  if (redraw !== -1 && !/\$ shell \d+ ·/.test(screen) && !screen.includes("·$1")) break;
}
proc.terminal!.resize(99, 30);
await wait(350);
redraw = output.lastIndexOf("\x1b[2J");
screen = clean(output.slice(redraw));
check("result delivered to chat", clean(output).includes("[shell"));
check("model answered after delivery", clean(output).includes("saw the ticks"));
check("monitor strip removed after finish", !/\$ shell \d+ ·/.test(screen));
check("tab indicator cleared", !screen.includes("·$1"));
if (process.exitCode) {
  for (const l of screen.split("\n")) {
    if (/\$ shell \d+ ·|·\$1/.test(l)) console.log("MATCH:", JSON.stringify(l.trim().slice(0, 120)));
  }
}

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

rmSync(profile, { recursive: true, force: true });
