import { expect, test } from "bun:test";
import { streamChat } from "../src/api";
import { loadConfig } from "../src/config";

const encoder = new TextEncoder();

test("a user interrupt mid-stream keeps the partial (abortedByUser)", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      const stream = new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":"Hello"}}]}\n\n'));
          c.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{"content":" world"}}]}\n\n'));
        },
        pull() {
          return new Promise(() => {}); // never finish: the stream stays open
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    },
  });
  const config = { ...loadConfig(), providerUrl: `http://localhost:${server.port}/v1`, maxRetries: 0 };
  const controller = new AbortController();
  let got = "";
  const result = await streamChat({
    config,
    messages: [{ role: "user", content: "hi" }],
    tools: [],
    signal: controller.signal,
    onContent: (chunk) => {
      got += chunk;
      if (got.includes("Hello")) controller.abort();
    },
  });
  server.stop(true);
  expect(result.abortedByUser).toBe(true);
  expect(result.content.length).toBeGreaterThan(0);
});
