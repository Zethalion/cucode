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
    // DSML scraping is DS4-scoped: the extraction/stripping machinery only
    // touches streams from engines whose profile opts in (ds4-1214).
    model: "deepseek-v4.1-flash-1214",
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

test("streamChat leaves DSML-shaped text alone for non-DS4 models", async () => {
  // An unprofiled model gets no wire scraping: DeepSeek-style tags in its
  // output are treated as its own markup, kept verbatim, never counted.
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"keep < | DSML | > whole"}}]}',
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

  expect(result.content).toBe("keep < | DSML | > whole");
  expect(result.dsmlTags).toBe(0);

  server.stop();
});

test("streamChat keeps text-channel mark-up when the engine opts out", async () => {
  // A profiled native-translation serve (qwen38-next opts out of wire DSML
  // scraping): its own tool-call spellings must reach the screen whole, in
  // either spelling, and must never be mistaken for a DSML draft.
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"keep <tool_call|> tail"}}]}',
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
    model: "Qwen3.8-Flash-Next-IQ3_S",
    maxContext: 4096,
    shell: "bash",
    systemPrompt: "test",
  };

  const result = await streamChat({
    config,
    messages: [{ role: "user", content: "hi" }],
    tools: [],
  });

  expect(result.content).toBe("keep <tool_call|> tail");
  expect(result.dsmlTags).toBe(0);
  expect(result.toolCalls.length).toBe(0);

  server.stop();
});

test("DS4 1214 folds [analysis], <think> and truncated </think markers into reasoning", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"content":"visible\\n<think>\\ninner thought\\n</think The answer\\n"}}]}',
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
    model: "deepseek-v4.1-flash-1214",
    maxContext: 4096,
    shell: "bash",
    systemPrompt: "test",
  };

  const result = await streamChat({
    config,
    messages: [{ role: "user", content: "hi" }],
    tools: [],
  });

  expect(result.content).toBe("visible\nThe answer");
  expect(result.reasoning).toBe("inner thought");
  server.stop();
});

test("streamChat drops malformed reasoning] tool-call names and keeps valid calls", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"reasoning]","arguments":"{}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"c2","type":"function","function":{"name":"shell","arguments":"{\\"command\\":\\"ls\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });

  const config: Config = {
    ...loadConfig(),
    providerUrl: `http://127.0.0.1:${server.port}/v1`,
    apiKey: "",
    model: "deepseek-v4.1-flash-1214",
    maxContext: 4096,
    shell: "bash",
    systemPrompt: "test",
  };

  const result = await streamChat({
    config,
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "shell", description: "", parameters: {} } }],
  });

  expect(result.toolCalls.length).toBe(1);
  expect(result.toolCalls[0].function.name).toBe("shell");
  expect(result.toolCalls[0].function.arguments).toBe('{"command":"ls"}');
  server.stop();
});

test("streamChat concatenates fragmented streamed tool-call names", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"she"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"name":"ll","arguments":"{\\"command\\":\\"ls\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });

  const config: Config = {
    ...loadConfig(),
    providerUrl: `http://127.0.0.1:${server.port}/v1`,
    apiKey: "",
    model: "deepseek-v4.1-flash-1214",
    maxContext: 4096,
    shell: "bash",
    systemPrompt: "test",
  };

  const result = await streamChat({
    config,
    messages: [{ role: "user", content: "hi" }],
    tools: [{ type: "function", function: { name: "shell", description: "", parameters: {} } }],
  });

  expect(result.toolCalls.length).toBe(1);
  expect(result.toolCalls[0].function.name).toBe("shell");
  expect(result.toolCalls[0].function.arguments).toBe('{"command":"ls"}');
  server.stop();
});

test("streamChat accepts multiple tool calls per turn for DS4 1214", async () => {
  const server = Bun.serve({
    port: 0,
    fetch() {
      return sse([
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"shell","arguments":"{\\"command\\":\\"ls\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"c2","type":"function","function":{"name":"read_file","arguments":"{\\"path\\":\\"a.ts\\"}"}}]}}]}',
        "\n",
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
        "\n",
        "data: [DONE]\n",
      ]);
    },
  });

  const config: Config = {
    ...loadConfig(),
    providerUrl: `http://127.0.0.1:${server.port}/v1`,
    apiKey: "",
    model: "deepseek-v4.1-flash-1214",
    maxContext: 4096,
    shell: "bash",
    systemPrompt: "test",
  };

  const result = await streamChat({
    config,
    messages: [{ role: "user", content: "hi" }],
    tools: [
      { type: "function", function: { name: "shell", description: "", parameters: {} } },
      { type: "function", function: { name: "read_file", description: "", parameters: {} } },
    ],
  });

  expect(result.toolCalls.length).toBe(2);
  expect(result.toolCalls[0].function.name).toBe("shell");
  expect(result.toolCalls[1].function.name).toBe("read_file");
  server.stop();
});
