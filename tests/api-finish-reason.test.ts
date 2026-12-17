import { expect, test } from "bun:test";
import { streamChat } from "../src/api";
import { loadConfig, type Config } from "../src/config";

const encoder = new TextEncoder();

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

function mockConfig(port: number): Config {
  return {
    ...loadConfig(),
    providerUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "",
    model: "mock-model",
    maxContext: 4096,
    maxRetries: 0,
  };
}

// One served answer, one finish_reason, whatever the engine wants to admit.
async function ask(port: number): Promise<string | null | undefined> {
  const result = await streamChat({
    config: mockConfig(port),
    messages: [{ role: "user", content: "go" }],
    tools: [],
  });
  return result.finishReason;
}

test("the engine's finish_reason is kept on the result", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"clean answer"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });
  expect(await ask(server.port!)).toBe("stop");
  server.stop();
});

test("a token-capped cutoff says 'length', not 'stop'", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"cut off mid sen"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"length"}],"usage":{"prompt_tokens":2,"completion_tokens":8,"total_tokens":10}}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });
  expect(await ask(server.port!)).toBe("length");
  server.stop();
});

test("providers that omit finish_reason report null, not a fake stop", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"mystery"}}]}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });
  expect(await ask(server.port!)).toBeNull();
  server.stop();
});
