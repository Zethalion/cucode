const encoder = new TextEncoder();
const PORT = 43201;

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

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

    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"second reply"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":3,"total_tokens":13}}',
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

proc.terminal.write("first\r");
await new Promise((resolve) => setTimeout(resolve, 100));
proc.terminal.write("second\r");
await new Promise((resolve) => setTimeout(resolve, 1500));
proc.terminal.write("/quit\r");

await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
console.log(clean);
console.log("--- checks ---");
console.log("queued message shown:", clean.includes("Queued message"));
console.log("second prompt sent:", clean.includes("second reply"));
console.log("queue status shown:", clean.includes("queue "));
