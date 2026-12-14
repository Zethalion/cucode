const encoder = new TextEncoder();
const PORT = 43206;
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
    // Session auto-naming fires a small titler call after the first turn;
    // it must not masquerade as the prompt request under test.
    if (!String(body.messages?.[0]?.content ?? "").startsWith("You title coding-agent sessions")) {
      lastBody = body;
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Edited prompt received."}}]}',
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

proc.terminal!.write("hello world");
await new Promise((resolve) => setTimeout(resolve, 150));

// Ctrl+Left: move to the start of "world".
proc.terminal!.write("\x1b[1;5D");
await new Promise((resolve) => setTimeout(resolve, 100));

proc.terminal!.write("brave ");
await new Promise((resolve) => setTimeout(resolve, 100));
proc.terminal!.write("\r");
await new Promise((resolve) => setTimeout(resolve, 1200));
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const user = (lastBody?.messages ?? []).find((m: any) => m.role === "user")?.content ?? "";

console.log("--- checks ---");
console.log("prompt edited with Ctrl+Left:", user === "hello brave world");
console.log("reply shown:", clean.includes("Edited prompt received."));

export {};
