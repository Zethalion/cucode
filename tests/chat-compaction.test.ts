import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "cucode-chat-compaction-"));
const previousHome = process.env.CUCODE_HOME;
process.env.CUCODE_HOME = join(root, "home");

const compact = await import("../src/compact");
const configModule = await import("../src/config");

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
    server.stop();
  });
});
