// Tool-call liveness smoke: while the model is streaming a tool call, the
// status bar must keep moving. A tool-call reply carries no content deltas
// (the DSML draft is filtered out of onContent, native tool_calls deltas
// carry no content at all), so the live ctx readout and the tok/s figure
// used to sit frozen for the whole tool-call stretch. The mock drips 30
// tool_calls argument fragments at ~100ms, then answers in a second request.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43282;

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
        encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"tool live"}}]}\ndata: [DONE]\n\n'),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    const hasToolResult = body.messages?.some((message: any) => message.role === "tool");
    const isPrompt = body.messages?.some(
      (message: any) => message.role === "user" && message.content === "go",
    ) && !hasToolResult;

    if (isPrompt) {
      // The tool-call turn: the shell command's JSON arguments arrive in 30
      // fragments, exactly like a streamed write_file would.
      const args = JSON.stringify({ command: `echo ${"x".repeat(400)}` });
      const piece = Math.ceil(args.length / 30);
      const stream = new ReadableStream({
        async start(c) {
          for (let i = 0; i < 30; i += 1) {
            const frag = args.slice(i * piece, (i + 1) * piece);
            const call =
              i === 0
                ? { index: 0, id: "c1", function: { name: "shell", arguments: frag } }
                : { index: 0, function: { arguments: frag } };
            c.enqueue(
              encoder.encode(
                `data: {"choices":[{"index":0,"delta":{"tool_calls":[${JSON.stringify(call)}]}}]}\n\n`,
              ),
            );
            await Bun.sleep(100);
          }
          c.enqueue(
            encoder.encode(
              'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
            ),
          );
          c.enqueue(encoder.encode("data: [DONE]\n\n"));
          c.close();
        },
      });
      return new Response(stream, {
        headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
      });
    }

    // The follow-up answer after the tool result lands.
    const stream = new ReadableStream({
      async start(c) {
        for (let i = 1; i <= 10; i += 1) {
          c.enqueue(
            encoder.encode(
              `data: {"choices":[{"index":0,"delta":{"content":"word${i} "}}]}\n\n`,
            ),
          );
          await Bun.sleep(100);
        }
        c.enqueue(
          encoder.encode(
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":300,"completion_tokens":80,"total_tokens":380}}\n\n',
          ),
        );
        c.enqueue(encoder.encode("data: [DONE]\n\n"));
        c.close();
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-tool-live-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-tool-live-ws-"));
let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_SHELL: "bash",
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

// Watch the raw PTY stream across the tool-call streaming window (~3s).
const ctxSeen: string[] = [];
const speedSeen: string[] = [];
let liveToolSeen = false;
let liveBoxHeaderSeen = false;
let liveBoxHintSeen = false;
let liveBoxBandSeen = false;
let mark = output.length;
for (let s = 0; s < 8; s += 1) {
  await wait(400);
  const chunk = output.slice(mark);
  mark = output.length;
  const plainChunk = chunk.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
  // Row-diff frames only repaint changed rows, so header, content and hint can
  // arrive in different samples; collect them across the streaming window.
  if (plainChunk.includes("shell(") && plainChunk.includes("…")) liveToolSeen = true;
  if (plainChunk.includes("shell ·")) liveBoxHeaderSeen = true;
  if (plainChunk.includes("LMB expand")) liveBoxHintSeen = true;
  if (chunk.includes("48;5;17")) liveBoxBandSeen = true;
  for (const m of chunk.matchAll(/ctx ([\d,]+)\/4,096/g)) ctxSeen.push(m[1]);
  for (const m of chunk.matchAll(/(\d+\.\d) tok\/s/g)) speedSeen.push(m[1]);
}

const distinctCtx = new Set(ctxSeen);
check("ctx readout grows while the tool call streams", distinctCtx.size >= 3);
check("tok/s updates while the tool call streams", new Set(speedSeen).size >= 3);
check("tool call streams to console", liveToolSeen);
check(
  "streamed tool call stays in collapsed box",
  liveBoxHeaderSeen && liveBoxHintSeen && liveBoxBandSeen,
);

// The tool ran and the answer arrived: the turn completed normally.
await wait(4000);
const clean = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
check("tool result box shown", clean.includes("echo"));
check("follow-up answer rendered", clean.includes("word10"));

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

rmSync(profile, { recursive: true, force: true });
rmSync(workspace, { recursive: true, force: true });
