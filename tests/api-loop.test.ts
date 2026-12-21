import { expect, test } from "bun:test";
import { RepetitionSentinel, streamChat } from "../src/api";
import { trimReasoningForContext } from "../src/text";
import { loadConfig, type Config } from "../src/config";

const LOOP_UNIT =
  "Wait that's T with stem top and bottom row. Standard T spawn is `[[1,0],[0,1],[1,1],[2,1]]`? Let's use known: ";

test("sentinel catches a verbatim loop (period need not divide a fixed window)", () => {
  const s = new RepetitionSentinel();
  let fired = false;
  for (let i = 0; i < 8 && !fired; i += 1) fired = s.feed(LOOP_UNIT);
  expect(fired).toBe(true);
});

test("sentinel ignores two copies and scattered repeats", () => {
  const s = new RepetitionSentinel();
  expect(s.feed(LOOP_UNIT)).toBe(false);
  expect(s.feed(LOOP_UNIT)).toBe(false);
  const t = new RepetitionSentinel();
  for (const part of [LOOP_UNIT, " different middle here. ", LOOP_UNIT, " another middle. ", LOOP_UNIT, " end"]) {
    if (t.feed(part)) throw new Error("scattered repeats must not fire");
  }
  expect(t.feed("done")).toBe(false);
});

test("sentinel ignores varied code blocks", () => {
  const s = new RepetitionSentinel();
  let fired = false;
  for (let i = 0; i < 12 && !fired; i += 1) {
    fired = s.feed(`  .card-${i} {\n    padding: ${i}px;\n    margin: ${i}px;\n    border: ${i}px solid #3${i}3;\n  }\n`);
  }
  expect(fired).toBe(false);
});

test("trimReasoningForContext keeps head and tail only past the limit", () => {
  expect(trimReasoningForContext("short", 10)).toBe("short");
  expect(trimReasoningForContext("short", 0)).toBe("short");
  const long = "H".repeat(100) + "M".repeat(100) + "T".repeat(100);
  const trimmed = trimReasoningForContext(long, 100);
  expect(trimmed.startsWith("H".repeat(50))).toBe(true);
  expect(trimmed.endsWith("T".repeat(50))).toBe(true);
  expect(trimmed.includes("[…reasoning trimmed…]")).toBe(true);
  expect(trimmed.length).toBeLessThan(long.length);
});

// ------------------------------------------------- streamChat watchdog wiring

const encoder = new TextEncoder();

function sse(lines: string[]): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const line of lines) controller.enqueue(encoder.encode(line));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function delta(content?: string, reasoning?: string): string {
  const d: Record<string, string> = {};
  if (content !== undefined) d.content = content;
  if (reasoning !== undefined) d.reasoning_content = reasoning;
  return `data: {"choices":[{"index":0,"delta":${JSON.stringify(d)}}]}\n\n`;
}

const DONE = 'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n';

function mockConfig(port: number | undefined, over: Partial<Config>): Config {
  return {
    ...loadConfig(),
    providerUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "",
    model: "mock-model",
    maxRetries: 0,
    debugEnabled: false,
    ...over,
  };
}

test("streamChat retries a looping stream once with a nudge", async () => {
  let requests = 0;
  let retryMessages: { role: string; content: string }[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      requests += 1;
      if (requests === 1) {
        const lines: string[] = [];
        for (let i = 0; i < 8; i += 1) lines.push(delta(LOOP_UNIT));
        return sse(lines);
      }
      retryMessages = (await req.json()).messages;
      return sse([delta("recovered"), DONE]);
    },
  });
  const result = await streamChat({
    config: mockConfig(server.port, { maxReasoningChars: 0 }),
    messages: [{ role: "user", content: "go" }],
    tools: [],
  });
  expect(result.content).toBe("recovered");
  expect(result.attempt).toBe(2);
  expect(result.loopAborted).toBeUndefined();
  expect(retryMessages.at(-1)?.content).toContain("watchdog");
  server.stop();
});

test("thinking budget trips the watchdog and retries", async () => {
  let requests = 0;
  const server = Bun.serve({
    port: 0,
    fetch() {
      requests += 1;
      if (requests === 1) {
        const lines: string[] = [];
        for (let i = 0; i < 10; i += 1) {
          lines.push(delta(undefined, `Reasoning about something entirely different here, number ${i}.`));
        }
        return sse(lines);
      }
      return sse([delta(undefined, "brief thought"), delta("done"), DONE]);
    },
  });
  const result = await streamChat({
    config: mockConfig(server.port, { maxReasoningChars: 200 }),
    messages: [{ role: "user", content: "go" }],
    tools: [],
  });
  expect(result.attempt).toBe(2);
  expect(result.reasoning).toBe("brief thought");
  expect(result.content).toBe("done");
  expect(result.loopAborted).toBeUndefined();
  server.stop();
});

test("a second looping attempt returns the partial with the flag", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      const lines: string[] = [];
      for (let i = 0; i < 8; i += 1) lines.push(delta(LOOP_UNIT));
      return sse(lines);
    },
  });
  const result = await streamChat({
    config: mockConfig(server.port, { maxReasoningChars: 0 }),
    messages: [{ role: "user", content: "go" }],
    tools: [],
  });
  expect(result.loopAborted).toBe("repetition");
  expect(result.attempt).toBe(2);
  expect(result.content.length).toBeGreaterThan(0);
  server.stop();
});

test("sampling knobs reach the request body", async () => {
  let body: any;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      body = await req.json();
      return sse([delta("ok"), DONE]);
    },
  });
  await streamChat({
    config: mockConfig(server.port, { temperature: 0.7, topP: 0.9, maxReasoningChars: 0 }),
    messages: [{ role: "user", content: "go" }],
    tools: [],
  });
  expect(body.temperature).toBe(0.7);
  expect(body.top_p).toBe(0.9);
  await streamChat({
    config: mockConfig(server.port, { temperature: 1.0, topP: 0, maxReasoningChars: 0 }),
    messages: [{ role: "user", content: "go" }],
    tools: [],
  });
  expect(body.temperature).toBe(1.0);
  expect(body.top_p).toBeUndefined();
  server.stop();
});

test("loops inside the thinking channel trip the guard too", async () => {
  let requests = 0;
  const server = Bun.serve({
    port: 0,
    fetch() {
      requests += 1;
      if (requests === 1) {
        // The loop lives only in reasoning_content (the tetris session's
        // shape); the cap is off, so only the sentinel can trip here.
        const lines: string[] = [];
        for (let i = 0; i < 8; i += 1) lines.push(delta(undefined, LOOP_UNIT));
        return sse(lines);
      }
      return sse([delta(undefined, "concise thought"), delta("recovered"), DONE]);
    },
  });
  const result = await streamChat({
    config: mockConfig(server.port, { maxReasoningChars: 0 }),
    messages: [{ role: "user", content: "go" }],
    tools: [],
  });
  expect(result.attempt).toBe(2);
  expect(result.reasoning).toBe("concise thought");
  expect(result.content).toBe("recovered");
  expect(result.loopAborted).toBeUndefined();
  server.stop();
});

test("a thinking-budget retry disables thinking via chat_template_kwargs", async () => {
  const bodies: any[] = [];
  let requests = 0;
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      bodies.push(await req.json());
      requests += 1;
      if (requests === 1) {
        const lines: string[] = [];
        for (let i = 0; i < 12; i += 1) {
          lines.push(delta(undefined, `Some lengthy consideration number ${i} about the task at hand.`));
        }
        return sse(lines);
      }
      return sse([delta("direct answer"), DONE]);
    },
  });
  const result = await streamChat({
    config: mockConfig(server.port, { maxReasoningChars: 200 }),
    messages: [{ role: "user", content: "go" }],
    tools: [],
  });
  expect(result.attempt).toBe(2);
  expect(result.content).toBe("direct answer");
  expect(bodies[0].chat_template_kwargs).toBeUndefined();
  expect(bodies[1].chat_template_kwargs).toEqual({ enable_thinking: false });
  server.stop();
});
