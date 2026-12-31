import { expect, test } from "bun:test";
import { streamChat, toPlainReplayWire, toWireMessage } from "../src/api";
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

function okSse(): Response {
  return sse([
    'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
    "\n",
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":1,"total_tokens":6}}',
    "\n",
    "data: [DONE]\n",
  ]);
}

function testConfig(port: number | undefined): Config {
  return {
    ...loadConfig(),
    providerUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "",
    model: "mock-model",
    // These cases exercise the thinking-channel degrade rung explicitly;
    // keep the saved workspace preference from changing that contract.
    reasoningInContext: true,
    maxContext: 4096,
    maxRetries: 0,
    // Sampler kwargs the degrade ladder must drop at level 1 alongside
    // temperature/top_p: pin them present at level 0, gone at level 1.
    topK: 20,
    minP: 0.05,
  };
}

// Chat history whose replay (tool_calls + tool result + a replayed thinking
// channel) is what strict templates choke on after the poisoned-arguments
// incident, and what strict schemas refuse field-by-field.
function replayMessages() {
  return [
    { role: "system" as const, content: "sys" },
    {
      role: "assistant" as const,
      content: "thinking",
      reasoning_content: "because",
      tool_calls: [{ id: "c1", type: "function" as const, function: { name: "shell", arguments: '{"command":"ls"}' } }],
    },
    { role: "tool" as const, content: "out", tool_call_id: "c1", name: "shell" },
    { role: "user" as const, content: "go on" },
  ];
}

test("provider payload-rejection walks the degrade ladder to plain replay, then sticks", async () => {
  const bodies: any[] = [];
  const notices: string[] = [];
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      calls += 1;
      const body = await req.json();
      bodies.push(body as any);
      if (calls <= 4) {
        return new Response("json: unsupported: Unterminated string starting at: line 1 column 30 (char 33)", { status: 400 });
      }
      return okSse();
    },
  });
  const config = testConfig(server.port);

  const result = await streamChat({
    config,
    messages: replayMessages() as any,
    tools: [{ type: "function", function: { name: "shell" } }],
    onNotice: (m) => notices.push(m),
  });
  expect(result.content).toBe("ok");
  expect(calls).toBe(5);
  expect(notices).toHaveLength(4);

  // level 0: full request, thinking replayed.
  expect(bodies[0].temperature).toBeDefined();
  expect(bodies[0].top_k).toBe(20);
  expect(bodies[0].min_p).toBe(0.05);
  expect(bodies[0].tools).toBeDefined();
  expect(bodies[0].messages[1].tool_calls).toBeDefined();
  expect(bodies[0].messages[1].reasoning_content).toBe("because");
  // level 1: the thinking channel goes first - tools and sampling survive.
  expect(bodies[1].messages[1].reasoning_content).toBeUndefined();
  expect(bodies[1].temperature).toBeDefined();
  expect(bodies[1].top_k).toBe(20);
  expect(bodies[1].tools).toBeDefined();
  expect(notices[0]).toContain("thinking channel");
  // level 2: sampling/template kwargs dropped, tools kept.
  expect(bodies[2].temperature).toBeUndefined();
  expect(bodies[2].top_p).toBeUndefined();
  expect(bodies[2].top_k).toBeUndefined();
  expect(bodies[2].min_p).toBeUndefined();
  expect(bodies[2].tools).toBeDefined();
  // level 3: tools dropped, structured replay still present.
  expect(bodies[3].tools).toBeUndefined();
  expect(bodies[3].tool_choice).toBeUndefined();
  expect(bodies[3].messages[1].tool_calls).toBeDefined();
  // level 4: plain text replay: no tools, no tool_calls, all-string content.
  expect(bodies[4].tools).toBeUndefined();
  expect(bodies[4].messages[1].tool_calls).toBeUndefined();
  expect(String(bodies[4].messages[1].content)).toContain("[called shell");
  expect(bodies[4].messages[2].role).toBe("user");
  expect(String(bodies[4].messages[2].content)).toContain("[tool result]");
  expect(bodies[4].messages.every((m: any) => typeof m.content === "string")).toBe(true);
  expect(notices[3]).toContain("plain text");

  // Sticky: the same config starts at the level that worked - one request.
  const second = await streamChat({
    config,
    messages: replayMessages() as any,
    tools: [{ type: "function", function: { name: "shell" } }],
    onNotice: (m) => notices.push(m),
  });
  expect(second.content).toBe("ok");
  expect(calls).toBe(6);
  expect(notices).toHaveLength(4);
  expect(bodies[5].tools).toBeUndefined();
  expect(bodies[5].temperature).toBeUndefined();
  expect(bodies[5].messages[1].tool_calls).toBeUndefined();
  server.stop();
});

test("a strict schema refusing the thinking field keeps tools and sampling", async () => {
  const bodies: any[] = [];
  const notices: string[] = [];
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      calls += 1;
      const body = await req.json();
      bodies.push(body as any);
      // The one provider shape this ladder must punish least: it objects
      // only to the field that postdates the OpenAI message spec.
      const hasReasoning = (body.messages ?? []).some((m: any) => m.reasoning_content !== undefined);
      if (hasReasoning) {
        return new Response('{"error":{"message":"Unrecognized field: reasoning_content"}}', { status: 400 });
      }
      return okSse();
    },
  });
  const config = testConfig(server.port);

  const result = await streamChat({
    config,
    messages: replayMessages() as any,
    tools: [{ type: "function", function: { name: "shell" } }],
    onNotice: (m) => notices.push(m),
  });
  expect(result.content).toBe("ok");
  expect(calls).toBe(2);
  expect(notices[0]).toContain("thinking channel");
  // The accepted request kept everything the next rung would have cost.
  expect(bodies[1].temperature).toBeDefined();
  expect(bodies[1].tools).toBeDefined();
  expect(bodies[1].messages[1].tool_calls).toBeDefined();
  expect(bodies[1].messages[1].reasoning_content).toBeUndefined();

  // Sticky level 1: the next turn rides the light shape without re-walking.
  const second = await streamChat({
    config,
    messages: replayMessages() as any,
    tools: [{ type: "function", function: { name: "shell" } }],
    onNotice: (m) => notices.push(m),
  });
  expect(second.content).toBe("ok");
  expect(calls).toBe(3);
  expect(notices).toHaveLength(1);
  expect(bodies[2].temperature).toBeDefined();
  expect(bodies[2].tools).toBeDefined();
  server.stop();
});

test("a non-payload 400 (content policy) is not retried", async () => {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch() {
      calls += 1;
      return new Response('{"error":{"message":"content policy: input flagged by safety filter"}}', { status: 400 });
    },
  });
  let message = "";
  try {
    await streamChat({ config: testConfig(server.port), messages: [{ role: "user", content: "hi" }], tools: [] });
  } catch (error) {
    message = (error as Error).message;
  }
  expect(message).toContain("content policy");
  expect(calls).toBe(1);
  server.stop();
});

test("an unrecoverable payload rejection quotes the failing request offset", async () => {
  let calls = 0;
  const server = Bun.serve({
    port: 0,
    async fetch() {
      calls += 1;
      return new Response("json: unsupported: Unterminated string starting at: line 1 column 12 (char 17)", { status: 400 });
    },
  });
  let message = "";
  try {
    await streamChat({ config: testConfig(server.port), messages: [{ role: "user", content: "hi" }], tools: [] });
  } catch (error) {
    message = (error as Error).message;
  }
  expect(calls).toBe(4); // ladder exhausted
  expect(message).toContain("near offset 17");
  expect(message).toContain("\u27EAHERE\u27EB");
  server.stop();
});

test("toPlainReplayWire folds every structured part into plain role/content", () => {
  const wires = [
    toWireMessage({ role: "system", content: "sys" }),
    toWireMessage({
      role: "assistant",
      content: "looking",
      tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: '{"path":"a.ts"}' } }],
    }),
    toWireMessage({ role: "tool", content: "file text", tool_call_id: "c1", name: "read_file", images: ["data:image/png;base64,B"] }),
    toWireMessage({ role: "user", content: "next" }),
  ] as any[];
  const plain = toPlainReplayWire(wires) as any[];
  expect(plain[0]).toEqual({ role: "system", content: "sys" });
  expect(plain[1]).toEqual({ role: "assistant", content: 'looking\n[called read_file: {"path":"a.ts"}]' });
  expect(plain[2].role).toBe("user");
  expect(plain[2].tool_call_id).toBeUndefined();
  expect(plain[2].content).toBe("[tool result] file text\n[image omitted]");
  expect(plain[3]).toEqual({ role: "user", content: "next" });
});
