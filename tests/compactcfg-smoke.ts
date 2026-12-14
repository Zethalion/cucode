import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43210;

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
      'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-compactcfg-"));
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

proc.terminal!.write("/compactcfg show\r");
await wait(200);
proc.terminal!.write("/compactcfg trigger 75\r");
await wait(200);
proc.terminal!.write("/compactcfg keep 1234\r");
await wait(200);
proc.terminal!.write("/compactcfg instr keep task direction and facts\r");
await wait(200);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const configPath = join(profile, ".cucode", "config.json");
const saved = JSON.parse(readFileSync(configPath, "utf8"));
const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

console.log("--- checks ---");
console.log("trigger saved:", saved.compactTriggerPercent === 75);
console.log("keep saved:", saved.compactKeepTokens === 1234);
console.log("instructions saved:", saved.compactInstructions === "keep task direction and facts");
console.log("show output visible:", clean.includes("compaction trigger"));

rmSync(profile, { recursive: true, force: true });
