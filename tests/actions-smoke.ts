import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43216;

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    await req.json();
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"action reply"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-actions-"));
let output = "";

const proc = Bun.spawn(["bun", "src/main.ts"], {
  cwd: process.cwd(),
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
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

proc.terminal!.write("action test\r");
await wait(900);
proc.terminal!.write("/actions show\r");
await wait(300);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const logPath = join(profile, ".cucode", "actions.log");
const log = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

console.log("--- checks ---");
console.log("action log exists:", log.length > 0);
console.log("prompt logged:", log.includes("prompt"));
console.log("turn start logged:", log.includes("turn_start"));
console.log("actions show visible:", clean.includes("action log:"));

rmSync(profile, { recursive: true, force: true });
