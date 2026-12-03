import { streamChat } from "../src/api";
import { loadConfig, type Config } from "../src/config";

const encoder = new TextEncoder();
const PORT = 43204;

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
  fetch() {
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"First answer"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{"reasoning_content":"secret thought"}}]}',
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

const config: Config = {
  ...loadConfig(),
  providerUrl: `http://127.0.0.1:${PORT}/v1`,
  apiKey: "",
  model: "mock-model",
  maxContext: 4096,
  reasoningInContext: true,
  showReasoning: true,
};

const result = await streamChat({ config, messages: [{ role: "user", content: "hi" }], tools: [] });
console.log(JSON.stringify(result, null, 2));
server.stop();
