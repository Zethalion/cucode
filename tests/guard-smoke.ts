const encoder = new TextEncoder();
const PORT = 43201;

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
      'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"","tool_calls":[{"index":0,"id":"call_guard","type":"function","function":{"name":"glob","arguments":"{\\"pattern\\":\\"src/*.ts\\"}"}}]}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":100,"completion_tokens":10,"total_tokens":110}}',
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
    CUCODE_MAX_REPEATED_CALLS: "3",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
});

proc.terminal!.write("List files.\r");
await new Promise((resolve) => setTimeout(resolve, 3000));
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
console.log(clean.split("\n").slice(-25).join("\n"));
console.log("--- checks ---");
console.log("repeated-call guard:", clean.includes("Stopped after repeated tool call"));
console.log("tool ran at least twice:", (clean.match(/tool     › glob/g) || []).length >= 2);

export {};
