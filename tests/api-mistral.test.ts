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

function nemochonkConfig(port: number | undefined): Config {
  return {
    ...loadConfig(),
    providerUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "",
    // The Mistral 5 family (NemoChonk) gets its own text-channel parser
    // (src/mistral.ts); the DS4-only DSML machinery stays out.
    model: "nemochonk-ultra-uncensored",
    maxContext: 524288,
    shell: "bash",
    systemPrompt: "test",
  };
}

// Replay of the exact failure recorded in session f0490756: the serve put
// the call in the text channel and finished the turn with stop, so cucode
// executed nothing and the user kept typing "tool call format failed".
test("streamChat scrapes a Mistral 5 bracket call out of streamed content", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"I’ll check the tone function.\\n[TOOL_CALLS]read_file[ARGS]{\\"path\\": \\"a.ts\\", \\"limit\\": 36}\\n"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });

  const result = await streamChat({
    config: nemochonkConfig(server.port),
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "read_file", description: "", parameters: {} } }],
  });

  expect(result.toolCalls.length).toBe(1);
  expect(result.toolCalls[0].function.name).toBe("read_file");
  expect(JSON.parse(result.toolCalls[0].function.arguments)).toEqual({ path: "a.ts", limit: 36 });
  expect(result.content).toBe("I’ll check the tone function.\n");
  expect(result.content).not.toContain("TOOL_CALLS");

  server.stop();
});

test("streamChat scrapes bracket calls from the reasoning channel too", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"reasoning_content":"thinking [TOOL_CALLS]shell[ARGS]{\\"command\\": \\"ls\\"}\\n"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"content":"done"}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });

  const result = await streamChat({
    config: nemochonkConfig(server.port),
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "shell", description: "", parameters: {} } }],
  });

  expect(result.toolCalls.length).toBe(1);
  expect(result.toolCalls[0].function.name).toBe("shell");
  expect(result.reasoning).not.toContain("TOOL_CALLS");

  server.stop();
});

test("non-streaming Mistral 5 replies get their bracket calls parsed", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return Response.json({
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: 'closing up.\n[TOOL_CALLS]shell[ARGS]{"command": "ls"}\n',
            },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      });
    },
  });

  const result = await streamChat({
    config: nemochonkConfig(server.port),
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "shell", description: "", parameters: {} } }],
  });

  expect(result.toolCalls.length).toBe(1);
  expect(result.toolCalls[0].function.name).toBe("shell");
  expect(result.content).toBe("closing up.\n");

  server.stop();
});

test("a complete XML call recovers a truncated native tool call", async () => {
  const xml = '<tool_call><tool_call><function=read_file>\n<arguments>{"path":"a.ts"}</arguments>\n</function>\n</tool_call>';
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "broken", type: "function", function: { name: "read_file", arguments: "{" } }] } }] })}`,
        "\n",
        `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: xml } }] })}`,
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });

  const result = await streamChat({
    config: nemochonkConfig(server.port),
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "read_file", description: "", parameters: {} } }],
  });

  expect(result.toolCalls).toHaveLength(1);
  expect(result.toolCalls[0].function.name).toBe("read_file");
  expect(JSON.parse(result.toolCalls[0].function.arguments)).toEqual({ path: "a.ts" });
  expect(result.content).toBe("");
  server.stop();
});

test("native tool_calls still win for a NemoChonk turn that serves them properly", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"shell","arguments":"{\\"command\\":\\"ls\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });

  const result = await streamChat({
    config: nemochonkConfig(server.port),
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "shell", description: "", parameters: {} } }],
  });

  expect(result.toolCalls.length).toBe(1);
  expect(result.toolCalls[0].function.name).toBe("shell");

  server.stop();
});
