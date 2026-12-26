// Thinking-channel wire dialect (bug 2b): providers spell the reasoning
// field differently in both directions. Internally the channel is always
// ChatMessage.reasoning_content; on the wire cucode must answer each
// provider in the tongue that provider itself served - learned per config
// from the replies, pinned by the model profile when it states one - and
// the degrade ladder must strip the field under every dialect spelling.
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

/** Streams thinking on `field`, then an answer. */
function sseWithReasoning(field: string): Response {
  return sse([
    `data: {"choices":[{"index":0,"delta":{"${field}":"why"}}]}`,
    "\n",
    'data: {"choices":[{"index":0,"delta":{"content":"answer"}}]}',
    "\n",
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}',
    "\n",
    "data: [DONE]\n",
  ]);
}

function okSse(): Response {
  return sse([
    'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
    "\n",
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1,"total_tokens":6}}',
    "\n",
    "data: [DONE]\n",
  ]);
}

function testConfig(port: number): Config {
  return {
    ...loadConfig(),
    providerUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "",
    model: "mock-model",
    maxContext: 4096,
    maxRetries: 0,
    // Pin the knob: the developer's real config.json may hold either value.
    reasoningInContext: true,
  };
}

// History as cucode stores it internally: the canonical field, whatever the
// provider spelled on the wire.
function history() {
  return [
    { role: "system" as const, content: "sys" },
    { role: "assistant" as const, content: "answer", reasoning_content: "why" },
    { role: "user" as const, content: "again" },
  ];
}

test("a provider serving `reasoning` gets its replies replayed as `reasoning`", async () => {
  const bodies: any[] = [];
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      calls += 1;
      bodies.push(await req.json());
      return calls === 1 ? sseWithReasoning("reasoning") : okSse();
    },
  });
  const config = testConfig(server.port as number);

  const first = await streamChat({ config, messages: [{ role: "user", content: "hi" }] as any, tools: [] });
  expect(first.reasoning).toBe("why"); // learned on the wire, stored internally

  const second = await streamChat({ config, messages: history() as any, tools: [] });
  expect(second.content).toBe("ok");
  const assistant = bodies[1].messages[1];
  expect(assistant.reasoning).toBe("why"); // answered in the provider's tongue
  expect(assistant.reasoning_content).toBeUndefined();

  // Deterministic: a third turn renames identically (byte-stable replay).
  await streamChat({ config, messages: history() as any, tools: [] });
  expect(JSON.stringify(bodies[2].messages)).toBe(JSON.stringify(bodies[1].messages));
  server.stop();
});

test("the canonical spelling round-trips untouched", async () => {
  const bodies: any[] = [];
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      calls += 1;
      bodies.push(await req.json());
      return calls === 1 ? sseWithReasoning("reasoning_content") : okSse();
    },
  });
  const config = testConfig(server.port as number);
  await streamChat({ config, messages: [{ role: "user", content: "hi" }] as any, tools: [] });
  await streamChat({ config, messages: history() as any, tools: [] });
  const assistant = bodies[1].messages[1];
  expect(assistant.reasoning_content).toBe("why");
  expect(assistant.reasoning).toBeUndefined();
  server.stop();
});

test("the degrade ladder strips the thinking field under its dialect name", async () => {
  const bodies: any[] = [];
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      calls += 1;
      const body = await req.json();
      bodies.push(body);
      // This provider speaks `reasoning` inbound but its strict schema
      // refuses the field on replay: rejection names the dialect spelling.
      const raw = JSON.stringify(body.messages ?? []);
      if (raw.includes('"reasoning"')) {
        return new Response('{"error":{"message":"Unrecognized field: reasoning"}}', { status: 400 });
      }
      return calls === 1 ? sseWithReasoning("reasoning") : okSse();
    },
  });
  const config = testConfig(server.port as number);

  // Turn 1 teaches the dialect ("reasoning"), turn 2 gets refused and must
  // degrade to level 1 - dropping the renamed field, keeping tools.
  await streamChat({ config, messages: [{ role: "user", content: "hi" }] as any, tools: [] });
  const second = await streamChat({
    config,
    messages: history() as any,
    tools: [{ type: "function", function: { name: "shell" } }],
  });
  expect(second.content).toBe("ok");
  expect(calls).toBe(3);
  const refused = bodies[1].messages[1];
  const accepted = bodies[2].messages[1];
  expect(refused.reasoning).toBe("why");
  expect(accepted.reasoning).toBeUndefined();
  expect(accepted.reasoning_content).toBeUndefined();
  expect(bodies[2].tools).toBeDefined(); // level 1 cost speed, not capability
  server.stop();
});

test("chat mode with hidden thinking strips reasoning and omits empty tools", async () => {
  const bodies: any[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      bodies.push(await req.json());
      return okSse();
    },
  });
  const config = { ...testConfig(server.port as number), chatShowReasoning: false };
  await streamChat({
    config,
    messages: history() as any,
    tools: [],
    chatMode: true,
  });
  const body = bodies[0];
  expect(body.messages[1].reasoning_content).toBeUndefined();
  expect(body.messages[1].reasoning).toBeUndefined();
  expect(body.tools).toBeUndefined();
  expect(body.tool_choice).toBeUndefined();
  server.stop();
});
