const encoder = new TextEncoder();
const PORT = 43202;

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
    const hasTool = (body.messages ?? []).some((m: any) => m.role === "tool");
    if (!hasTool) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"","tool_calls":[{"index":0,"id":"call_shell","type":"function","function":{"name":"shell","arguments":"{\\"command\\":\\"echo hello from confirm\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":100,"completion_tokens":10,"total_tokens":110}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"Command finished."}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":150,"completion_tokens":8,"total_tokens":158}}',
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
    CUCODE_SHELL_MODE: "confirm",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
});

proc.terminal!.write("Run the confirm test.\r");
await new Promise((resolve) => setTimeout(resolve, 1200));
proc.terminal!.write("y\r");
await new Promise((resolve) => setTimeout(resolve, 1500));
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
console.log(clean.split("\n").slice(-30).join("\n"));
console.log("--- checks ---");
console.log("confirmation shown:", clean.includes("Run shell command?"));
console.log("shell executed:", clean.includes("hello from confirm"));
console.log("final content:", clean.includes("Command finished."));

export {};
