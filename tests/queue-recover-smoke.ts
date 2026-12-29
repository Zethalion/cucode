// Isolated settings home. A smoke that starts cucode in this folder without it
// restores the developer's own tab strip and session records from ~/.cucode,
// streams mock replies through them, and writes the result back over their
// history. CUCODE_HOME moves config, sessions, tabs, logs, memory and the PID
// registry together, so nothing the run does can touch a real session.
import { mkdtempSync as __mkHome, rmSync as __rmHome } from "node:fs";
import { tmpdir as __homeTmp } from "node:os";
import { join as __homeJoin } from "node:path";
const __SMOKE_HOME = __mkHome(__homeJoin(__homeTmp(), "cucode-smoke-home-"));
process.env.CUCODE_HOME = __SMOKE_HOME;
process.env.USERPROFILE = __SMOKE_HOME;
process.on("exit", () => {
  try {
    __rmHome(__SMOKE_HOME, { recursive: true, force: true });
  } catch {
    // A leftover temp home is the temp cleaner's problem, never the test's.
  }
});

const encoder = new TextEncoder();
const PORT = 43202;

function delayedSse(lines: string[], delayMs: number): Response {
  const stream = new ReadableStream({
    start(controller) {
      setTimeout(() => {
        for (const line of lines) controller.enqueue(encoder.encode(line));
        controller.close();
      }, delayMs);
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const messages = body.messages ?? [];
    const lastUser = messages.filter((m: any) => m.role === "user").pop();
    const text = lastUser?.content ?? "";

    if (text.includes("first")) {
      return delayedSse([
        'data: {"choices":[{"index":0,"delta":{"content":"first reply"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}',
        "\n",
        "data: [DONE]\n",
      ], 800);
    }

    return delayedSse([
      'data: {"choices":[{"index":0,"delta":{"content":"second reply"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}',
      "\n",
      "data: [DONE]\n",
    ], 100);
  },
});

let output = "";
const proc = Bun.spawn(["bun", "src/main.ts"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
    CUCODE_SHELL: "bash",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
});

await new Promise((resolve) => setTimeout(resolve, 1200)); // startup/input ready
proc.terminal!.write("first\r");
await new Promise((resolve) => setTimeout(resolve, 100));
proc.terminal!.write("second\r");
await new Promise((resolve) => setTimeout(resolve, 100));
proc.terminal!.write("\x12"); // Ctrl-R recover
await new Promise((resolve) => setTimeout(resolve, 700));
proc.terminal!.write("\r"); // submit recovered message
await new Promise((resolve) => setTimeout(resolve, 1500));
proc.terminal!.write("/quit\r");

await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
console.log(clean);
console.log("--- checks ---");
console.log("recovered message shown:", clean.includes("Recovered queued message"));
console.log("recovered prompt submitted:", clean.includes("second reply"));
console.log("queue status shown:", clean.includes("\u23ce queued"));

export {};
