// Status-bar liveness smoke: while a turn streams, the ctx readout must
// grow with the answer (not freeze until the usage report lands) and the
// tok/s figure must change over the stream. The mock provider drips 40
// chunks at ~100ms intervals so a turn lasts ~4 seconds.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43281;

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
        encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"status live"}}]}\ndata: [DONE]\n\n'),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    const stream = new ReadableStream({
      async start(c) {
        for (let i = 1; i <= 40; i += 1) {
          c.enqueue(
            encoder.encode(
              `data: {"choices":[{"index":0,"delta":{"content":"word${i} "}}]}\n\n`,
            ),
          );
          await Bun.sleep(100);
        }
        c.enqueue(
          encoder.encode(
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":100,"completion_tokens":400,"total_tokens":500}}\n\n',
          ),
        );
        c.enqueue(encoder.encode("data: [DONE]\n\n"));
        c.close();
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-status-live-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-status-live-ws-"));
let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
  stdout: "ignore",
  stderr: "ignore",
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: string[] = [];
const check = (name: string, pass: boolean) => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) process.exitCode = 1;
};

await wait(1200);
proc.terminal!.write("\r"); // dismiss the startup chooser
await wait(300);
proc.terminal!.write("go\r");

// Watch the raw PTY stream for the duration of the turn.
const ctxSeen: string[] = [];
const speedSeen: string[] = [];
let mark = output.length;
for (let s = 0; s < 10; s += 1) {
  await wait(450);
  const chunk = output.slice(mark);
  mark = output.length;
  for (const m of chunk.matchAll(/ctx ([\d,]+)\/4,096/g)) ctxSeen.push(m[1]);
  for (const m of chunk.matchAll(/(\d+\.\d) tok\/s/g)) speedSeen.push(m[1]);
}
await wait(1200);

const distinctCtx = new Set(ctxSeen);
check("ctx readout grows during the stream", distinctCtx.size >= 3);
check("ctx climbs toward the final usage", ctxSeen.length > 0 && ctxSeen[ctxSeen.length - 1] !== "133");
check("tok/s updates during the stream", new Set(speedSeen).size >= 3);

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
check("final ctx lands at the usage total", clean.includes("ctx 500/4,096"));

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

rmSync(profile, { recursive: true, force: true });
rmSync(workspace, { recursive: true, force: true });
