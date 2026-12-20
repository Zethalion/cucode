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
const PORT = 43207;
let lastBody: any = null;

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
    const body = await req.json();
    // The session titler side-call must not masquerade as the prompt request.
    if (!String(body.messages?.at(-1)?.content ?? "").startsWith("You title coding-agent sessions")) {
      lastBody = body;
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"reply"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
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

proc.terminal!.write("first prompt\r");
await wait(1000);
proc.terminal!.write("second prompt\r");
await wait(1000);

// Up twice: second prompt, then first prompt.
proc.terminal!.write("\x1b[A");
await wait(80);
proc.terminal!.write("\x1b[A");
await wait(80);

// Down: next message in history.
proc.terminal!.write("\x1b[B");
await wait(80);

// Up again: back to the first prompt.
proc.terminal!.write("\x1b[A");
await wait(80);

// Edit the recalled line and submit it as a new prompt.
proc.terminal!.write(" edited\r");
await wait(1000);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const userMessages = (lastBody?.messages ?? []).filter((m: any) => m.role === "user");
const lastUser = userMessages[userMessages.length - 1]?.content ?? "";

console.log("--- checks ---");
console.log("history recalled and edited:", lastUser === "first prompt edited");
console.log("new prompt submitted:", clean.includes("first prompt edited"));

export {};
