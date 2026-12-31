import { describe, expect, test } from "bun:test";
import { loadConfig, type Config } from "../src/config";
import { runSubagent, subagentBudget, subagentLoad, SUBAGENT_TOOLS } from "../src/subagents";
import { enabledToolDefinitions, runTool } from "../src/tools";
import { pluginToolDefinitions } from "../src/surfaces";
import { ensureBuiltinPluginsActivated } from "../src/plugins";

ensureBuiltinPluginsActivated();

const encoder = new TextEncoder();

function sse(frames: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

/** One SSE event, terminated the way the spec says (a blank line between them). */
function frame(payload: unknown): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

const DONE = {
  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
  usage: { prompt_tokens: 5, completion_tokens: 4, total_tokens: 9 },
};

/** One plain answer. */
function answer(text: string): Response {
  return sse([frame({ choices: [{ index: 0, delta: { content: text } }] }), frame(DONE), "data: [DONE]\n\n"]);
}

/** One tool call, streamed the way a server streams it. */
function call(name: string, args: Record<string, unknown>): Response {
  return sse([
    frame({
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [{ index: 0, id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } }],
          },
        },
      ],
    }),
    frame({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
    "data: [DONE]\n\n",
  ]);
}

function mockConfig(port: number, parallel: number, parked = 0): Config {
  return {
    ...loadConfig(),
    providerUrl: `http://127.0.0.1:${port}/v1`,
    apiKey: "",
    model: "mock-model",
    maxContext: 4096,
    maxRetries: 0,
    providerParallel: parallel,
    providerParked: parked,
  };
}

/** A server that answers each request from a script, and records the bodies. */
function scripted(port: number, script: Array<(body: unknown, active: number) => Response | Promise<Response>>) {
  const bodies: unknown[] = [];
  let active = 0;
  let peakActive = 0;
  let index = 0;
  const server = Bun.serve({
    port,
    fetch: async (req) => {
      if (!new URL(req.url).pathname.endsWith("/chat/completions")) return new Response("", { status: 404 });
      bodies.push(await req.json());
      active += 1;
      peakActive = Math.max(peakActive, active);
      const next = script[Math.min(index, script.length - 1)];
      index += 1;
      try {
        return await next(bodies[bodies.length - 1], active);
      } finally {
        active -= 1;
      }
    },
  });
  return { server, bodies, load: () => ({ requests: bodies.length, peakActive }) };
}

const idle = () => answer("done");

describe("subagents", () => {
  test("a worker reads with its own tools and reports back", async () => {
    const fake = scripted(43291, [
      () => call("grep", { pattern: "workerBudget" }),
      () => answer("workerBudget lives in src/capacity.ts:363."),
    ]);
    const calls: string[] = [];
    try {
      const result = await runSubagent(
        { task: "Where is workerBudget defined?" },
        {
          config: mockConfig(43291, 2),
          cwd: "/tmp",
          tools: [],
          runTool: async (name, raw) => {
            calls.push(`${name}:${raw}`);
            return "src/capacity.ts:363: export function workerBudget";
          },
        },
      );
      expect(result.report).toBe("workerBudget lives in src/capacity.ts:363.");
      expect(result.steps).toBe(1);
      expect(result.toolCalls).toBe(1);
      expect(calls).toEqual(['grep:{"pattern":"workerBudget"}']);
      // The worker's second request is a fresh four-message conversation: its
      // own brief, the brief it was sent, its tool call and the tool's answer.
      // Nothing of the conversation that sent it travels - that is the point.
      const second = fake.bodies[1] as { messages: Array<{ role: string; content: string }> };
      expect(second.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
      expect(second.messages[0].content).toContain("subagent inside cucode");
      expect(second.messages[3].content).toContain("workerBudget");
      expect(second.messages.length).toBe(4);
    } finally {
      fake.server.stop();
    }
  });

  test("no slot means no generation spent", async () => {
    const fake = scripted(43292, [idle]);
    try {
      const result = await runSubagent({ task: "read something" }, {
        config: mockConfig(43292, 1, 4),
        cwd: "/tmp",
        tools: [],
        runTool: async () => "unused",
      });
      expect(result.report).toBe("");
      expect(result.refused).toContain("no slot to run a worker in");
      expect(fake.load().requests).toBe(0);
    } finally {
      fake.server.stop();
    }
  });

  test("one spare slot runs one worker at a time", async () => {
    const fake = scripted(43293, [
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return answer("first report");
      },
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return answer("second report");
      },
    ]);
    const deps = {
      config: mockConfig(43293, 2),
      cwd: "/tmp",
      tools: [],
      runTool: async () => "out",
    };
    try {
      expect(subagentBudget(deps.config)).toBe(1);
      const both = await Promise.all([
        runSubagent({ task: "one" }, deps),
        runSubagent({ task: "two" }, deps),
      ]);
      expect(both.map((r) => r.report)).toEqual(["first report", "second report"]);
      // Two workers asked for, one slot available: the provider's limit held.
      expect(fake.load().peakActive).toBe(1);
      expect(subagentLoad()).toEqual({ inUse: 0, waiting: 0 });
    } finally {
      fake.server.stop();
    }
  });

  test("an aborted waiter does not consume the next worker slot", async () => {
    const fake = scripted(43297, [
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return answer("first report");
      },
      () => answer("next report"),
    ]);
    const deps = {
      config: mockConfig(43297, 2),
      cwd: "/tmp",
      tools: [],
      runTool: async () => "out",
    };
    const controller = new AbortController();
    try {
      const first = runSubagent({ task: "first" }, deps);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const cancelled = runSubagent({ task: "cancelled" }, { ...deps, signal: controller.signal });
      await new Promise((resolve) => setTimeout(resolve, 20));
      controller.abort();
      await expect(cancelled).rejects.toThrow("subagent cancelled");
      const next = runSubagent({ task: "next" }, deps);
      const results = await Promise.all([first, next]);
      expect(results.map((result) => result.report)).toEqual(["first report", "next report"]);
      expect(subagentLoad()).toEqual({ inUse: 0, waiting: 0 });
    } finally {
      fake.server.stop();
    }
  });

  test("runTool forwards its abort signal to the worker", async () => {
    const fake = scripted(43298, [
      async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        return answer("too late");
      },
    ]);
    const controller = new AbortController();
    try {
      const pending = runTool(
        "subagent",
        JSON.stringify({ task: "read something" }),
        mockConfig(43298, 2),
        "/tmp",
        undefined,
        undefined,
        "build",
        undefined,
        "code",
        controller.signal,
      );
      setTimeout(() => controller.abort(), 20);
      await expect(pending).rejects.toThrow();
      expect(subagentLoad()).toEqual({ inUse: 0, waiting: 0 });
    } finally {
      fake.server.stop();
    }
  });

  test("three slots offer two workers, and the tool appears with them", async () => {
    expect(subagentBudget(mockConfig(1, 4))).toBe(3);
    const names = (parallel: number): string[] => {
      const config = mockConfig(1, parallel);
      return [
        ...enabledToolDefinitions(config).map((tool) => tool.function.name),
        ...pluginToolDefinitions("code", { config, cwd: "/tmp", mode: "build", cucodeMode: "code" })
          .map((tool) => tool.function.name),
      ];
    };
    expect(names(1)).not.toContain("subagent");
    expect(names(2)).toContain("subagent");
    // A worker never gets a write tool, whatever the slot count.
    expect(SUBAGENT_TOOLS).not.toContain("write_file");
    expect(SUBAGENT_TOOLS).not.toContain("edit_file");
  });

  test("runTool answers a call the provider cannot host, in words", async () => {
    const out = await runTool("subagent", JSON.stringify({ task: "read the repo" }), mockConfig(1, 1), "/tmp");
    expect(out).toContain("subagent did not run");
    expect(out).toContain("no slot for a worker");
  });

  test("a worker that reaches for a write tool is refused, not obeyed", async () => {
    const fake = scripted(43294, [
      () => call("write_file", { path: "x.ts", content: "boom" }),
      () => answer("I could not write, so I read instead."),
    ]);
    try {
      const out = await runTool(
        "subagent",
        JSON.stringify({ task: "find the answer and write it to x.ts" }),
        mockConfig(43294, 2),
        "/tmp",
      );
      expect(out).toContain("I could not write, so I read instead.");
      const second = fake.bodies[1] as { messages: Array<{ role: string; content: string }> };
      const toolMessage = second.messages.find((m) => m.role === "tool");
      expect(toolMessage?.content).toContain("is not available to a subagent");
      expect(toolMessage?.content).toContain("it does not change things");
    } finally {
      fake.server.stop();
    }
  });

  test("a worker that runs out of rounds still writes the report", async () => {
    // Rounds are the budget for reading, not for answering: when they run out
    // the worker is asked once more with no tools, and what it knows comes back.
    const fake = scripted(43295, [
      () => call("grep", { pattern: "again" }),
      () => answer("src/capacity.ts:331 decides it; I stopped reading there."),
    ]);
    try {
      const result = await runSubagent(
        { task: "loop", maxSteps: 1 },
        { config: mockConfig(43295, 2), cwd: "/tmp", tools: [], runTool: async () => "same output" },
      );
      expect(result.steps).toBe(1);
      expect(result.toolCalls).toBe(1);
      expect(result.report).toContain("src/capacity.ts:331 decides it");
      expect(result.report).toContain("used its 1 rounds");
      // Request 0 was asked with the worker's tools and answered with a tool
      // call; request 1 is the wrap-up, sent with none, so reading is over.
      const wrap = fake.bodies[1] as { tools: unknown[] };
      expect(wrap.tools).toEqual([]);
    } finally {
      fake.server.stop();
    }
  });

  test("a worker that answers nothing says so", async () => {
    const fake = scripted(43296, [() => call("grep", { pattern: "again" })]);
    try {
      const result = await runSubagent(
        { task: "loop", maxSteps: 2 },
        { config: mockConfig(43296, 2), cwd: "/tmp", tools: [], runTool: async () => "same output" },
      );
      expect(result.steps).toBe(2);
      expect(result.report).toContain("produced no report");
      expect(result.toolCalls).toBe(2);
    } finally {
      fake.server.stop();
    }
  });

  test("a subagent call without a brief is an error, not a silent run", async () => {
    await expect(runTool("subagent", "{}", mockConfig(1, 3), "/tmp")).rejects.toThrow("subagent requires a task");
  });
});
