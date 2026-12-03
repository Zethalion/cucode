const encoder = new TextEncoder();
const PORT = 43213;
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
    lastBody = await req.json();
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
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

proc.terminal.write("abc");
await wait(100);

// Move cursor before "c".
proc.terminal.write("\x1b[D");
await wait(80);

// Delete the character to the right of the cursor.
proc.terminal.write("\x1b[3~");
await wait(100);

proc.terminal.write("\r");
await wait(800);
proc.terminal.write("/quit\r");
await proc.exited;
server.stop();

const user = (lastBody?.messages ?? []).find((m: any) => m.role === "user")?.content ?? "";
console.log("--- checks ---");
console.log("Delete removed right-hand character:", user === "ab");
