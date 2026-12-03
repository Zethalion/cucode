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

test("streamChat strips DSML from content and reasoning", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"hello <|DSML|> world < | DSML | >"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"reasoning_content":"think <｜DSML｜>"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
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
    shell: "bash",
    systemPrompt: "test",
  };

  const result = await streamChat({
    config,
    messages: [{ role: "user", content: "hi" }],
    tools: [],
  });

  expect(result.dsmlTags).toBe(3);
  expect(result.content).not.toContain("DSML");
  expect(result.reasoning).not.toContain("DSML");
  expect(result.content).toBe("hello  world ");

  server.stop();
});
