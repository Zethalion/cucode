import { expect, test } from "bun:test";
import { streamChat } from "../src/api";
import { loadConfig, type Config } from "../src/config";

const encoder = new TextEncoder();
let calls = 0;

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

test("streamChat retries a 500 response", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      calls += 1;
      if (calls === 1) {
        return new Response("temporary failure", { status: 500 });
      }
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1,"total_tokens":6}}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });

  const config: Config = {
    ...loadConfig(),
    providerUrl: `http://127.0.0.1:${server.port}/v1`,
    apiKey: "",
    model: "mock-model",
    maxContext: 4096,
    maxRetries: 1,
  };

  const result = await streamChat({
    config,
    messages: [{ role: "user", content: "hi" }],
    tools: [],
  });

  expect(result.content).toBe("ok");
  expect(calls).toBe(2);
  server.stop();
});
