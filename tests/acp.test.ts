import { describe, expect, test } from "bun:test";
import { AcpServer, type AcpServerOptions } from "../src/plugins/acp";
import { loadConfig } from "../src/config";
import { createSession, type SessionRecord } from "../src/session";

const config = () => {
  const cfg = loadConfig();
  cfg.providerUrl = "http://127.0.0.1:1";
  cfg.model = "acp-test";
  cfg.maxSteps = 4;
  cfg.maxToolCalls = 10;
  cfg.maxRepeatedCalls = 3;
  cfg.shellMode = "auto";
  cfg.mcpServers = [];
  return cfg;
};

const harness = (
  chat: AcpServerOptions["streamChat"],
  runTool?: AcpServerOptions["runTool"],
  configure?: (cfg: ReturnType<typeof config>) => void,
) => {
  const records = new Map<string, SessionRecord>();
  const messages: any[] = [];
  const cfg = config();
  configure?.(cfg);
  const server = new AcpServer({
    config: cfg,
    streamChat: chat,
    runTool,
    store: {
      load: (id) => records.get(id) ?? null,
      save: (record) => records.set(record.id, JSON.parse(JSON.stringify(record))),
    },
    output: (chunk) => {
      for (const line of chunk.split("\n")) if (line.trim()) messages.push(JSON.parse(line));
    },
  });
  return { server, records, messages };
};

const initialize = async (server: AcpServer, id = 1) => {
  await server.handleMessage({ jsonrpc: "2.0", id, method: "initialize", params: { protocolVersion: 1 } });
};

const response = (messages: any[], id: number) => messages.find((message) => message.id === id);

describe("ACP stdio agent", () => {
  test("initializes, creates a session, and streams a prompt", async () => {
    const chat = (async (options: any) => {
      options.onContent?.("Hello from ACP");
      return { content: "Hello from ACP", reasoning: "", toolCalls: [], dsmlTags: 0 };
    }) as any;
    const { server, records, messages } = harness(chat);
    await initialize(server);
    await server.handleMessage({
      jsonrpc: "2.0", id: 2, method: "session/new",
      params: { cwd: process.cwd(), mcpServers: [] },
    });
    const sessionId = response(messages, 2)?.result.sessionId as string;
    expect(sessionId).toBeTruthy();
    await server.handleMessage({
      jsonrpc: "2.0", id: 3, method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "Say hello" }] },
    });
    expect(response(messages, 3)?.result.stopReason).toBe("end_turn");
    expect(messages.some((message) =>
      message.method === "session/update" &&
      message.params.update.sessionUpdate === "agent_message_chunk" &&
      message.params.update.content.text === "Hello from ACP"
    )).toBe(true);
    expect(records.get(sessionId)?.messages.map((message) => message.role)).toEqual([
      "system", "user", "assistant",
    ]);
    server.close();
  });

  test("session/cancel aborts an in-flight prompt and returns cancelled", async () => {
    const chat = ((options: any) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        const error = new Error("Aborted");
        error.name = "AbortError";
        reject(error);
      });
    })) as any;
    const { server, messages } = harness(chat);
    await initialize(server);
    await server.handleMessage({
      jsonrpc: "2.0", id: 2, method: "session/new",
      params: { cwd: process.cwd(), mcpServers: [] },
    });
    const sessionId = response(messages, 2)?.result.sessionId as string;
    const prompt = server.handleMessage({
      jsonrpc: "2.0", id: 3, method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "Wait" }] },
    });
    await server.handleMessage({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
    await prompt;
    expect(response(messages, 3)?.result.stopReason).toBe("cancelled");
    server.close();
  });

  test("session/load replays saved conversation content", async () => {
    const chat = (async () => ({ content: "", reasoning: "", toolCalls: [], dsmlTags: 0 })) as any;
    const { server, records, messages } = harness(chat);
    const meta = createSession("saved ACP session");
    const record: SessionRecord = {
      ...meta,
      model: "acp-test",
      providerUrl: "http://127.0.0.1:1",
      tokensUsed: 0,
      messages: [
        { role: "system", content: "system" },
        { role: "user", content: "old question" },
        { role: "assistant", content: "old answer" },
      ],
      entries: [], history: ["old question"], queue: [],
    };
    records.set(record.id, record);
    await initialize(server);
    await server.handleMessage({
      jsonrpc: "2.0", id: 2, method: "session/load",
      params: { sessionId: record.id, cwd: process.cwd(), mcpServers: [] },
    });
    expect(response(messages, 2)?.result).toEqual({});
    expect(messages.some((message) =>
      message.method === "session/update" &&
      message.params.update.sessionUpdate === "agent_message_chunk" &&
      message.params.update.content.text === "old answer"
    )).toBe(true);
    server.close();
  });

  test("tool calls request permission and report completion", async () => {
    let providerCalls = 0;
    const chat = (async () => {
      providerCalls += 1;
      if (providerCalls === 1) {
        return {
          content: "", reasoning: "", dsmlTags: 0,
          toolCalls: [{
            id: "call-1", type: "function" as const,
            function: { name: "shell", arguments: JSON.stringify({ command: "echo hi" }) },
          }],
        };
      }
      return { content: "done", reasoning: "", toolCalls: [], dsmlTags: 0 };
    }) as any;
    let toolRuns = 0;
    const runTool = (async () => { toolRuns += 1; return "ok"; }) as any;
    const { server, messages } = harness(chat, runTool, (cfg) => { cfg.shellMode = "confirm"; });
    await initialize(server);
    await server.handleMessage({
      jsonrpc: "2.0", id: 2, method: "session/new",
      params: { cwd: process.cwd(), mcpServers: [] },
    });
    const sessionId = response(messages, 2)?.result.sessionId as string;
    const prompt = server.handleMessage({
      jsonrpc: "2.0", id: 3, method: "session/prompt",
      params: { sessionId, prompt: [{ type: "text", text: "Run a command" }] },
    });
    let permission: any;
    for (let attempt = 0; attempt < 20 && !permission; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      permission = messages.find((message) => message.method === "session/request_permission");
    }
    expect(permission).toBeTruthy();
    await server.handleMessage({
      jsonrpc: "2.0", id: permission.id,
      result: { outcome: { outcome: "selected", optionId: "allow_once" } },
    });
    await prompt;
    expect(toolRuns).toBe(1);
    expect(response(messages, 3)?.result.stopReason).toBe("end_turn");
    expect(messages.some((message) =>
      message.method === "session/update" &&
      message.params.update.sessionUpdate === "tool_call_update" &&
      message.params.update.status === "completed"
    )).toBe(true);
    server.close();
  });

  test("ACP streams through the real provider client", async () => {
    const provider = Bun.serve({
      port: 0,
      fetch() {
        const body =
          'data: {"choices":[{"index":0,"delta":{"content":"provider reply"}}]}\n\n' +
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
          "data: [DONE]\n";
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      },
    });
    try {
      const { server, messages } = harness(undefined, undefined, (cfg) => {
        cfg.providerUrl = `http://127.0.0.1:${provider.port}/v1`;
        cfg.model = "mock-model";
        cfg.maxRetries = 0;
      });
      await initialize(server);
      await server.handleMessage({
        jsonrpc: "2.0", id: 2, method: "session/new",
        params: { cwd: process.cwd(), mcpServers: [] },
      });
      const sessionId = response(messages, 2)?.result.sessionId as string;
      await server.handleMessage({
        jsonrpc: "2.0", id: 3, method: "session/prompt",
        params: { sessionId, prompt: [{ type: "text", text: "Hello" }] },
      });
      expect(response(messages, 3)?.result.stopReason).toBe("end_turn");
      expect(messages.some((message) =>
        message.method === "session/update" &&
        message.params.update.sessionUpdate === "agent_message_chunk" &&
        message.params.update.content.text === "provider reply"
      )).toBe(true);
      server.close();
    } finally {
      provider.stop();
    }
  });

  test("malformed input gets a JSON-RPC parse error", async () => {
    const { server, messages } = harness((async () => ({})) as any);
    await server.handleLine("{not json");
    expect(messages[0]?.error.code).toBe(-32700);
    server.close();
  });
});
