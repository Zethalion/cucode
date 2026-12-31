import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage } from "../src/api";

const root = mkdtempSync(join(tmpdir(), "cucode-chat-compaction-"));
const previousHome = process.env.CUCODE_HOME;
process.env.CUCODE_HOME = join(root, "home");

const compact = await import("../src/plugins/contextCompaction");
const configModule = await import("../src/config");
const api = await import("../src/api");

afterAll(() => {
  if (previousHome === undefined) delete process.env.CUCODE_HOME;
  else process.env.CUCODE_HOME = previousHome;
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {}
});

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

describe("chat compaction prompt", () => {
  test("uses persona-chat continuity wording, not coding handoff wording", async () => {
    const bodies: any[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        bodies.push(await req.json());
        return sse([
          'data: {"choices":[{"index":0,"delta":{"content":"Continuity notes"}}]}',
          "\n",
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}',
          "\n",
          "data: [DONE]\n",
        ]);
      },
    });
    const config = {
      ...configModule.loadConfig(),
      providerUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "",
      model: "mock-model",
      maxRetries: 0,
      compactKeepTokens: 1,
    };
    const messages = [
      { role: "system" as const, content: "Your name is Jane." },
      { role: "user" as const, content: "Hi, what are you doing?" },
      { role: "assistant" as const, content: "I was expecting you to join me outside" },
      { role: "user" as const, content: "Let's walk." },
      { role: "assistant" as const, content: "I was admiring your hair and eyes" },
    ];
    const outcome = await compact.compactMessages(messages, config, true, "Jane");
    expect(outcome.summary).toBe("Continuity notes");
    const body = bodies[0];
    expect(body.messages[0].content).toContain("persona chat conversation with Jane");
    expect(body.messages[1].content).toContain("Persona - identity");
    expect(body.messages[1].content).not.toContain("commits");
    expect(body.tools).toBeUndefined();
    expect(body.tool_choice).toBeUndefined();
    // The summarizer asks for notes, not thinking: thinking is disabled so a
    // verbose engine cannot stall compaction for minutes before emitting notes.
    expect(body.chat_template_kwargs?.enable_thinking).toBe(false);
    server.stop();
  });

  test("the notes request rides the live prompt when the live tool set is given", async () => {
    const bodies: any[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        bodies.push(await req.json());
        return sse([
          'data: {"choices":[{"index":0,"delta":{"content":"Handoff notes"}}]}',
          "\n",
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}',
          "\n",
          "data: [DONE]\n",
        ]);
      },
    });
    const config = {
      ...configModule.loadConfig(),
      providerUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "",
      model: "mock-model",
      maxRetries: 0,
      compactKeepTokens: 1,
    };
    const messages: ChatMessage[] = [
      { role: "system", content: "You are a coding agent." },
      { role: "user", content: "Fix the cache." },
      { role: "assistant", content: "Reading api.ts now." },
      { role: "user", content: "Also raise the pool." },
      { role: "assistant", content: "Done." },
    ];
    const tools = [
      { type: "function" as const, function: { name: "read_file", description: "Read a file", parameters: {} } },
    ];
    const outcome = await compact.compactMessages(
      messages,
      config,
      false,
      undefined,
      undefined,
      undefined,
      { tools },
    );
    expect(outcome.summary).toBe("Handoff notes");
    const body = bodies[0];
    // Same frozen head and the same tools as the live conversation: that is the
    // only shape under which a local engine reuses the conversation it parked.
    expect(body.messages[0].role).toBe("system");
    expect(body.messages[0].content).toBe("You are a coding agent.");
    expect(body.messages[1].content).toBe("Fix the cache.");
    expect(body.tools).toEqual(tools);
    // The ask is appended as one user turn over the prefix, and the history is
    // the turns themselves - no flattened, clipped transcript.
    const ask = body.messages[body.messages.length - 1];
    expect(ask.role).toBe("user");
    expect(ask.content).toContain("The history to compact is the conversation above");
    expect(ask.content).toContain("Write the handoff notes");
    expect(ask.content).not.toContain("Conversation to compact:");
    // Notes, not thinking: the cap and the template kwarg are per call, so the
    // request still carries the live config's replay shape.
    expect(body.chat_template_kwargs?.enable_thinking).toBe(false);
    server.stop();
  });

  test("a surface's own prompts still get the history to summarize", async () => {
    const bodies: any[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        bodies.push(await req.json());
        return sse([
          'data: {"choices":[{"index":0,"delta":{"content":"Continuity notes"}}]}',
          "\n",
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}',
          "\n",
          "data: [DONE]\n",
        ]);
      },
    });
    const config = {
      ...configModule.loadConfig(),
      providerUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "",
      model: "mock-model",
      maxRetries: 0,
      compactKeepTokens: 1,
    };
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "Do you remember the lighthouse?" },
      { role: "assistant", content: "Every dusk we walked the same stair." },
      { role: "user", content: "Tell me again." },
    ];
    await compact.compactMessages(messages, config, true, "Jane", {
      system: "COMPACT SYSTEM",
      user: "Write the continuity notes.",
    });
    const body = bodies[0];
    expect(body.messages[0].content).toBe("COMPACT SYSTEM");
    // The surface's wording used to replace the whole prompt, so the transcript
    // the ask referred to was never sent and the notes summarized nothing.
    expect(body.messages[1].content).toContain("Write the continuity notes.");
    expect(body.messages[1].content).toContain("Conversation to compact:");
    expect(body.messages[1].content).toContain("Every dusk we walked the same stair.");
    server.stop();
  });

  test("compaction after a prior compaction cuts the agentic tail, not just the summary note", async () => {
    const bodies: any[] = [];
    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        bodies.push(await req.json());
        return sse([
          'data: {"choices":[{"index":0,"delta":{"content":"Handoff notes"}}]}',
          "\n",
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}',
          "\n",
          "data: [DONE]\n",
        ]);
      },
    });
    const config = {
      ...configModule.loadConfig(),
      providerUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "",
      model: "mock-model",
      maxRetries: 0,
      compactKeepTokens: 500,
    };
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "system", content: "Earlier conversation summary:\nold notes" },
      { role: "user", content: "task prompt" },
    ];
    for (let i = 0; i < 20; i += 1) {
      messages.push({
        role: "assistant" as const,
        content: "",
        tool_calls: [{ id: `c${i}`, type: "function" as const, function: { name: "shell", arguments: "{}" } }],
      });
      messages.push({
        role: "tool" as const,
        content: `result ${i} ${"x".repeat(4000)}`,
        tool_call_id: `c${i}`,
        name: "shell",
      });
    }
    const before = api.estimateContextTokens(messages);
    const outcome = await compact.compactMessages(messages, config, false);
    expect(outcome.summary).toBe("Handoff notes");
    expect(outcome.dropped).toBeGreaterThan(1);
    expect(outcome.messages.length).toBeLessThan(messages.length);
    expect(outcome.messages[0].role).toBe("system");
    expect(outcome.messages[1].role).toBe("system");
    expect(String(outcome.messages[1].content)).toContain("Earlier conversation summary:\nHandoff notes");
    expect(outcome.messages[2].role).toBe("user");
    expect(outcome.messages[2].content).toBe("task prompt");
    expect(outcome.messages[3].role).toBe("assistant");
    expect(api.estimateContextTokens(outcome.messages)).toBeLessThan(before);
    server.stop();
  });

  test("a failed summary keeps the prior handoff notes and cuts older turns", async () => {
    const server = Bun.serve({
      port: 0,
      async fetch() {
        return new Response(
          JSON.stringify({
            error: { message: "this model's maximum context length is 4096 tokens" },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      },
    });
    const config = {
      ...configModule.loadConfig(),
      providerUrl: `http://127.0.0.1:${server.port}/v1`,
      apiKey: "",
      model: "mock-model",
      maxRetries: 0,
      maxContext: 4096,
      contextReserve: 64,
      compactTriggerPercent: 25,
      compactTriggerTokens: 0,
      compactKeepTokens: 600,
    };
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "system", content: "Earlier conversation summary:\nold notes" },
      { role: "user", content: "task prompt" },
    ];
    for (let i = 0; i < 20; i += 1) {
      messages.push({
        role: "assistant" as const,
        content: "",
        tool_calls: [{ id: `c${i}`, type: "function" as const, function: { name: "shell", arguments: "{}" } }],
      });
      messages.push({
        role: "tool" as const,
        content: `result ${i} ${"x".repeat(4000)}`,
        tool_call_id: `c${i}`,
        name: "shell",
      });
    }
    const before = api.estimateContextTokens(messages);
    const outcome = await compact.compactMessages(messages, config, false);
    expect(outcome.failure).toContain("4096");
    expect(outcome.summary).toBe("");
    expect(outcome.dropped).toBeGreaterThan(1);
    expect(String(outcome.messages[1].content)).toContain("Earlier conversation summary:\nold notes");
    expect(outcome.messages.some((m) => String(m.content).includes("Context compaction note:"))).toBe(true);
    expect(api.estimateContextTokens(outcome.messages)).toBeLessThan(before);
    server.stop();
  });
});
