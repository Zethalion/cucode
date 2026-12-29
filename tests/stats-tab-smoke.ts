// The second bar's Stats tab opens a full-size view, distinct from the compact
// stats popup opened by the status bar's ctx readout.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const encoder = new TextEncoder();
const PORT = 43320;
const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    if (tail.startsWith("You title coding-agent sessions")) {
      return new Response(
        'data: {"choices":[{"index":0,"delta":{"content":"stats test"}}]}\ndata: [DONE]\n\n',
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    return new Response(
      [
        'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
        "",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
        "",
        "data: [DONE]",
        "",
      ].join("\n"),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-stats-tab-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-stats-tab-ws-"));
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
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
  stdout: "ignore",
  stderr: "ignore",
});
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

await wait(1500);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
// Chat occupies the first view-tab body; Stats starts at column 8 and its
// label is clickable around column 10 on the second bar (row 2).
proc.terminal!.write("\x1b[<0;10;2M\x1b[<0;10;2m");
await wait(500);
proc.terminal!.resize(99, 30);
await wait(250);
proc.terminal!.resize(100, 30);
await wait(250);
const clean = output
  .slice(output.lastIndexOf("\x1b[2J"))
  .replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const checks = {
  fullStatsTitle: clean.includes("session statistics"),
  sessionMetadata: clean.includes("session:") && clean.includes("new"),
  modelAndLifetimeTotals: clean.includes("mock-model") && clean.includes("generated tok"),
  notCompactPopup: !clean.includes("esc or click outside"),
};
console.log("--- checks ---");
for (const [name, pass] of Object.entries(checks)) console.log(`${pass ? "✓" : "✗"} ${name}`);

proc.terminal!.write("/quit\r");
await Promise.race([proc.exited, wait(3000)]);
if (proc.exitCode === null) proc.kill();
server.stop();
rmSync(profile, { recursive: true, force: true });
rmSync(workspace, { recursive: true, force: true });
process.exitCode = Object.values(checks).every(Boolean) ? 0 : 1;
