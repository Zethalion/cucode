import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const encoder = new TextEncoder();
const PORT = 43200;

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

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const messages = body.messages ?? [];
    const hasTool = messages.some((m: any) => m.role === "tool");

    if (!hasTool) {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"","tool_calls":[{"index":0,"id":"call_test","type":"function","function":{"name":"glob","arguments":""}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"pattern\\":\\"src/*.ts\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":120,"completion_tokens":10,"total_tokens":130}}',
        "\n",
        "data: [DONE]\n",
      ]);
    }

    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"I listed the workspace. <|DSML|>"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":180,"completion_tokens":8,"total_tokens":188}}',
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
    // A DS4 name keeps the DSML guard fixture meaningful: wire scraping is
    // scoped to the DeepSeek dialect now. The throwaway CUCODE_HOME keeps
    // startup auto-binding's config write out of the real ~/.cucode.
    CUCODE_MODEL: "deepseek-v4.1-flash-1214",
    CUCODE_HOME: mkdtempSync(join(tmpdir(), "cuctui-")),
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

proc.terminal!.write("List files in the workspace.\r");
await new Promise((resolve) => setTimeout(resolve, 2500));

proc.terminal!.write("\x1b"); // open config menu
await new Promise((resolve) => setTimeout(resolve, 200));
proc.terminal!.write("\x1b"); // close config menu
await new Promise((resolve) => setTimeout(resolve, 200));
proc.terminal!.write("/quit\r");

await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
console.log(clean);
console.log("--- checks ---");
console.log("has token speed:", clean.includes("tok/s"));
console.log("has used ctx:", clean.includes("ctx "));
console.log("has config menu:", clean.includes("[About]") && clean.includes("Updates"));
console.log("has tool output:", clean.includes("glob"));
console.log("has DSML guard message:", clean.includes("Tool-call markup leaked into model text; stripped"));
console.log("raw DSML tag absent:", !clean.includes("<|DSML|>"));

export {};
