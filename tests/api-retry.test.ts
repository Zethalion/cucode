import { expect, test } from "bun:test";
import {
  estimateContextTokens,
  streamChat,
  toWireMessage,
  IMAGE_TOKEN_COST,
} from "../src/api";
import { loadConfig, type Config } from "../src/config";
import { parseArguments } from "../src/tools";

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

test("toWireMessage keeps plain messages as-is", () => {
  expect(toWireMessage({ role: "user", content: "hi" })).toEqual({
    role: "user",
    content: "hi",
  });
});

test("toWireMessage turns images into image_url content parts", () => {
  const wire = toWireMessage({
    role: "tool",
    content: "summary",
    tool_call_id: "c1",
    name: "read_file",
    images: ["data:image/jpeg;base64,AAAA"],
  }) as any;
  expect(wire.tool_call_id).toBe("c1");
  expect(wire.images).toBeUndefined();
  expect(wire.content).toEqual([
    { type: "text", text: "summary" },
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,AAAA" } },
  ]);
});

test("toWireMessage repairs truncated tool-call arguments on replay", () => {
  // A stream that ends mid-string leaves arguments that are not valid JSON;
  // strict providers 400 the whole request when they json-parse it.
  const truncated = '{"command":"cat > /tmp/x << EOF\\nA = 1\\nD = raw';
  const wire = toWireMessage({
    role: "assistant",
    content: "",
    tool_calls: [
      { id: "c1", type: "function", function: { name: "shell", arguments: truncated } },
      { id: "c2", type: "function", function: { name: "read_file", arguments: '{"path":"a.ts"}' } },
    ],
  }) as any;
  expect(JSON.parse(wire.tool_calls[0].function.arguments)).toEqual({
    incomplete_arguments: truncated,
  });
  // Valid arguments pass through untouched.
  expect(wire.tool_calls[1].function.arguments).toBe('{"path":"a.ts"}');
});

test("estimateContextTokens charges a fixed cost per attached image", () => {
  const text = [{ role: "user" as const, content: "hi" }];
  const withImage = [{ role: "user" as const, content: "hi", images: ["data:image/jpeg;base64,AAAA"] }];
  expect(estimateContextTokens(withImage) - estimateContextTokens(text)).toBe(IMAGE_TOKEN_COST);
});

test("streamChat sends the wire form with image parts", async () => {
  let body: any;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      body = await req.json();
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"seen"}}]}',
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
    maxRetries: 0,
  };

  const result = await streamChat({
    config,
    messages: [
      { role: "user", content: "what is this?", images: ["data:image/jpeg;base64,AAAA"] },
    ],
    tools: [],
  });

  expect(result.content).toBe("seen");
  expect(body.messages[0].content[1]).toEqual({
    type: "image_url",
    image_url: { url: "data:image/jpeg;base64,AAAA" },
  });
  server.stop();
});
test("parseArguments unwraps the incomplete_arguments replay wrapper", () => {
  expect(parseArguments('{"incomplete_arguments":"{\\"command\\":\\"ls\\"}"}')).toEqual({ command: "ls" });
  expect(() => parseArguments('{"incomplete_arguments":"{"}')).toThrow(/Invalid JSON tool arguments/);
});

test("toWireMessage drops malformed channel-marker tool-call names on replay", () => {
  const wire = toWireMessage({
    role: "assistant",
    content: "",
    tool_calls: [
      { id: "c1", type: "function", function: { name: "reasoning]", arguments: "{}" } },
      { id: "c2", type: "function", function: { name: "shell", arguments: '{"command":"ls"}' } },
    ],
  }) as any;
  expect(wire.tool_calls.length).toBe(1);
  expect(wire.tool_calls[0].function.name).toBe("shell");
});
