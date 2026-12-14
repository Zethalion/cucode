const encoder = new TextEncoder();
const PORT = 43203;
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
    lastBody = body;
    const userCount = (body.messages ?? []).filter((m: any) => m.role === "user").length;

    if (userCount <= 1) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"First answer"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"reasoning_content":"secret thought"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }

    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Second answer"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":80,"completion_tokens":5,"total_tokens":85}}',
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
    CUCODE_REASONING_IN_CONTEXT: "1",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
});

proc.terminal!.write("first prompt\r");
await new Promise((resolve) => setTimeout(resolve, 1500));
proc.terminal!.write("second prompt\r");
await new Promise((resolve) => setTimeout(resolve, 1500));
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const assistantMessages = (lastBody?.messages ?? []).filter((m: any) => m.role === "assistant");
const hasReasoningContext = assistantMessages.some((m: any) => String(m.content).includes("[reasoning]"));
console.log("last assistant messages:", JSON.stringify(assistantMessages, null, 2));
console.log("clean tail:", clean.slice(-1500));
console.log("--- checks ---");
console.log("reasoning in context:", hasReasoningContext);
console.log("reasoning shown:", clean.includes("secret thought"));
console.log("first answer shown:", clean.includes("First answer"));
console.log("second answer:", clean.includes("Second answer"));

export {};
