import { describe, expect, test } from "bun:test";
import {
  batchCapable,
  batchProbeUrls,
  contextProbeUrls,
  detectBatchCapability,
  detectContextSize,
  detectThinkingCapabilities,
  extractContextSize,
  extractModelName,
  delegationMode,
  extractParallel,
  extractParkedCaches,
  extractThinkingCapabilities,
  isLocalProvider,
  measureProviderConcurrency,
  modelProbeUrls,
} from "../src/provider";

describe("contextProbeUrls", () => {
  test("derives server-root and API-path candidates", () => {
    expect(contextProbeUrls("http://127.0.0.1:8080/v1")).toEqual([
      "http://127.0.0.1:8080/props",
      "http://127.0.0.1:8080/v1/props",
      "http://127.0.0.1:8080/slots",
    ]);
  });

  test("trailing slash does not duplicate", () => {
    const urls = contextProbeUrls("http://host:8080/v1/");
    expect(urls.filter((u) => u === "http://host:8080/props")).toHaveLength(1);
  });

  test("invalid or non-http URLs probe nothing", () => {
    expect(contextProbeUrls("not a url")).toEqual([]);
    expect(contextProbeUrls("ftp://host/x")).toEqual([]);
  });
});

describe("modelProbeUrls", () => {
  test("lists the model endpoint first, then the props endpoints", () => {
    expect(modelProbeUrls("http://127.0.0.1:8080/v1")).toEqual([
      "http://127.0.0.1:8080/v1/models",
      "http://127.0.0.1:8080/props",
      "http://127.0.0.1:8080/v1/props",
    ]);
  });

  test("invalid or non-http URLs probe nothing", () => {
    expect(modelProbeUrls("not a url")).toEqual([]);
    expect(modelProbeUrls("ftp://host/x")).toEqual([]);
  });
});

describe("extractModelName", () => {
  test("reads the OpenAI model list id", () => {
    expect(extractModelName({ data: [{ id: "qwen-7b" }] })).toBe("qwen-7b");
    expect(extractModelName({ models: [{ id: "llama-3" }] })).toBe("llama-3");
    expect(extractModelName([{ id: "a" }, { id: "b" }])).toBe("a");
    expect(extractModelName(["just-a-string"])).toBe("just-a-string");
  });

  test("falls back to llama.cpp /props alias then path", () => {
    expect(extractModelName({ model_alias: "my-model", model_path: "/x/y.gguf" })).toBe("my-model");
    expect(extractModelName({ model_path: "/x/y.gguf" })).toBe("/x/y.gguf");
  });

  test("empty payloads yield null", () => {
    expect(extractModelName({})).toBeNull();
    expect(extractModelName({ data: [] })).toBeNull();
    expect(extractModelName(null)).toBeNull();
  });
});

describe("extractContextSize", () => {
  test("reads llama.cpp /props keys", () => {
    expect(extractContextSize({ n_ctx: 8192 })).toBe(8192);
    expect(extractContextSize({ context_size: 4096 })).toBe(4096);
  });

  test("prefers the total window over per-slot values", () => {
    expect(extractContextSize({ total_n_ctx: 32768, n_ctx: 8192 })).toBe(32768);
  });

  test("takes the largest slot from a /slots array", () => {
    expect(extractContextSize([{ n_ctx: 4096 }, { n_ctx: 8192 }])).toBe(8192);
  });

  test("ignores junk and non-positive sizes", () => {
    expect(extractContextSize({})).toBeNull();
    expect(extractContextSize({ n_ctx: 0 })).toBeNull();
    expect(extractContextSize({ n_ctx: "8192" })).toBeNull();
    expect(extractContextSize("props")).toBeNull();
    expect(extractContextSize(null)).toBeNull();
  });
});

describe("detectContextSize", () => {
  test("probes /props on a live server", async () => {
    const server = Bun.serve({
      port: 43272,
      fetch(req) {
        if (req.url.endsWith("/props")) {
          return Response.json({ n_ctx: 12345, verbose_prompt: "x".repeat(1000) });
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      expect(await detectContextSize("http://127.0.0.1:43272/v1")).toBe(12345);
    } finally {
      server.stop();
    }
  });

  test("null when the provider exposes nothing", async () => {
    const server = Bun.serve({
      port: 43273,
      fetch: () => new Response("not found", { status: 404 }),
    });
    try {
      expect(await detectContextSize("http://127.0.0.1:43273/v1")).toBeNull();
    } finally {
      server.stop();
    }
  });

  test("null for an unreachable provider", async () => {
    expect(await detectContextSize("http://127.0.0.1:43274/v1", 500)).toBeNull();
  });
});

describe("extractThinkingCapabilities", () => {
  const template = `
{%- set thinking = enable_thinking is not defined or enable_thinking -%}
{%- set efforts = {'low': 50, 'medium': 75, 'high': 75, 'xhigh': 100, 'max': 100} -%}
{%- if reasoning_effort is defined and reasoning_effort is number -%}
{%- set budget = reasoning_effort -%}
{%- else -%}
{%- set budget = 75 -%}
{%- endif -%}
`;

  test("reads named levels, budgets, toggle and numeric support", () => {
    const caps = extractThinkingCapabilities({ chat_template: template, model_alias: "m" });
    expect(caps).not.toBeNull();
    expect(caps!.levels).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(caps!.budgets).toEqual({ low: 50, medium: 75, high: 75, xhigh: 100, max: 100 });
    expect(caps!.defaultBudget).toBe(75);
    expect(caps!.supportsThinkingToggle).toBe(true);
    expect(caps!.supportsNumericBudget).toBe(true);
    expect(caps!.model).toBe("m");
  });

  test("returns null without a chat_template or controls", () => {
    expect(extractThinkingCapabilities({})).toBeNull();
    expect(extractThinkingCapabilities({ chat_template: "plain" })).toBeNull();
    expect(extractThinkingCapabilities(null)).toBeNull();
  });
});

describe("detectThinkingCapabilities", () => {
  test("probes /props on a live server", async () => {
    const server = Bun.serve({
      port: 43275,
      fetch(req) {
        if (req.url.endsWith("/props")) {
          return Response.json({
            model_alias: "thinking-model",
            chat_template: "{%- set efforts = {'low': 50, 'max': 100} -%}{%- set budget = 75 -%} enable_thinking",
          });
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const caps = await detectThinkingCapabilities("http://127.0.0.1:43275/v1");
      expect(caps?.levels).toEqual(["low", "max"]);
      expect(caps?.model).toBe("thinking-model");
    } finally {
      server.stop();
    }
  });

  test("null when no /props thinking controls answer", async () => {
    const server = Bun.serve({
      port: 43276,
      fetch: () => Response.json({ chat_template: "plain" }),
    });
    try {
      expect(await detectThinkingCapabilities("http://127.0.0.1:43276/v1")).toBeNull();
    } finally {
      server.stop();
    }
  });
});

describe("batch capability", () => {
  test("batchProbeUrls covers slots, metrics and props", () => {
    const urls = batchProbeUrls("http://127.0.0.1:8080/v1");
    expect(urls).toContain("http://127.0.0.1:8080/slots");
    expect(urls).toContain("http://127.0.0.1:8080/metrics");
    expect(urls).toContain("http://127.0.0.1:8080/v1/metrics");
    expect(batchProbeUrls("not a url")).toEqual([]);
    expect(batchProbeUrls("ftp://host/x")).toEqual([]);
  });

  test("parallel and parked are read apart, because servers publish them apart", () => {
    // llama.cpp /slots: one entry per decode slot.
    expect(extractParallel([{ id: 0 }, { id: 1 }, { id: 2 }])).toBe(3);
    expect(extractParallel({ slots: [{ id: 0 }, { id: 1 }] })).toBe(2);
    expect(extractParallel({ n_parallel: 4 })).toBe(4);
    // The field llama.cpp actually answers with, and the value the live serve
    // reports while its launch config asks for two: read as declared, then
    // confirmed by timing - never taken as the last word.
    expect(extractParallel({ total_slots: 2 })).toBe(2);
    expect(extractParallel({ total_slots: 1, default_generation_settings: { n_ctx: 524288 } })).toBe(1);
    // The live Strata shape: one slot, four parked conversations.
    const strata = { engine: { conversation_cache_slots: 4, conversation_cache_mib: 8192 }, live: { queued: 0 } };
    expect(extractParallel(strata)).toBeNull();
    expect(extractParkedCaches(strata)).toBe(4);
    // A context size, a byte budget or a queue depth is not a slot count.
    expect(extractParallel({ slot_n_ctx: 524288, conversation_cache_mib: 8192 })).toBeNull();
    expect(extractParkedCaches({ n_parallel: 4, tokens: 900 })).toBeNull();
    expect(extractParallel([])).toBeNull();
    expect(extractParallel(null)).toBeNull();
    // Depth guard: a number buried five levels down is somebody else's field.
    expect(extractParallel({ a: { b: { c: { d: { n_parallel: 2 } } } } })).toBeNull();
  });

  test("only loopback servers are worth spending generations on", () => {
    expect(isLocalProvider("http://127.0.0.1:8080/v1")).toBe(true);
    expect(isLocalProvider("http://localhost:8080/v1")).toBe(true);
    expect(isLocalProvider("https://api.example.com/v1")).toBe(false);
    expect(isLocalProvider("nonsense")).toBe(false);
  });

  test("delegation mode follows the two numbers, not one", () => {
    expect(delegationMode({ parallel: 4, parked: 0 })).toBe("batch");
    expect(delegationMode({ parallel: 2, parked: 4 })).toBe("batch");
    // One slot but the conversation is parked while a worker runs: safe to
    // delegate, just not simultaneously.
    expect(delegationMode({ parallel: 1, parked: 4 })).toBe("handoff");
    // One slot, nothing parked: a second request costs the main thread its
    // whole prompt (a Glimmer serve starts exactly like this).
    expect(delegationMode({ parallel: 1, parked: 0 })).toBe("off");
    expect(delegationMode({ parallel: 0, parked: 0 })).toBe("off");
    expect(delegationMode(null)).toBe("off");
    expect(batchCapable(1)).toBe(false);
    expect(batchCapable(2)).toBe(true);
  });

  test("a declared parallel count is believed without touching the chat endpoint", async () => {
    let chats = 0;
    const server = Bun.serve({
      port: 43281,
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/slots") {
          return Response.json([{ id: 0 }, { id: 1 }, { id: 2 }, { id: 3 }]);
        }
        if (path === "/v1/chat/completions") {
          chats += 1;
          return Response.json({ choices: [{ message: { content: "ok" } }] });
        }
        return new Response("nope", { status: 404 });
      },
    });
    try {
      expect(await detectBatchCapability("http://127.0.0.1:43281/v1", "m")).toEqual({
        parallel: 4,
        parked: 0,
        method: "declared",
      });
      expect(chats).toBe(0);
    } finally {
      server.stop();
    }
  });

  test("parked caches are taken from the server, parallelism is measured", async () => {
    let tail: Promise<unknown> = Promise.resolve();
    const server = Bun.serve({
      port: 43284,
      fetch: (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/metrics") return Response.json({ engine: { conversation_cache_slots: 4 } });
        if (path !== "/v1/chat/completions") return new Response("", { status: 404 });
        // One slot: every request waits for the one before it.
        return new Promise<Response>((resolve) => {
          tail = tail.then(async () => {
            await new Promise((done) => setTimeout(done, 40));
            resolve(Response.json({ choices: [{ message: { content: "ok" } }] }));
          });
        });
      },
    });
    try {
      const cap = await detectBatchCapability("http://127.0.0.1:43284/v1", "m");
      expect(cap).toEqual({ parallel: 1, parked: 4, method: "declared+timed" });
      expect(delegationMode(cap)).toBe("handoff");
    } finally {
      server.stop();
    }
  });

  test("a declared single slot is overturned by the slots the server reports busy", async () => {
    // The live shape of a disagreeing server: /props declares total_slots 1
    // while /slots lists two, and both are busy at once. The larger declared
    // number wins, and the busy-slot watch confirms it rather than trusting it.
    let busy = 0;
    let peak = 0;
    const server = Bun.serve({
      port: 43285,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/props") return Response.json({ total_slots: 1, model_alias: "m" });
        if (path === "/slots") {
          return Response.json([
            { id: 0, n_ctx: 524288, is_processing: busy >= 1 },
            { id: 1, n_ctx: 524288, is_processing: busy >= 2 },
          ]);
        }
        if (path !== "/v1/chat/completions") return new Response("", { status: 404 });
        busy += 1;
        peak = Math.max(peak, busy);
        await new Promise((resolve) => setTimeout(resolve, 150));
        busy -= 1;
        return Response.json({ choices: [{ message: { content: "ok" } }] });
      },
    });
    try {
      const cap = await detectBatchCapability("http://127.0.0.1:43285/v1", "m");
      expect(cap).toEqual({ parallel: 2, parked: 0, method: "declared" });
      expect(delegationMode(cap)).toBe("batch");
      // A declared pair is not taken on faith alone: watching this same server
      // under load reports both slots busy, which is the confirmation.
      expect(await measureProviderConcurrency("http://127.0.0.1:43285/v1", "m", { probes: 2 })).toBe(2);
      expect(peak).toBeGreaterThanOrEqual(2);
    } finally {
      server.stop();
    }
  });

  test("one reported slot that answers three at once is still batch", async () => {
    // An engine can fold conversations into a single reported slot. The slot
    // count says one; the wall clock proves three were served together.
    const server = Bun.serve({
      port: 43288,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/slots") return Response.json([{ id: 0, is_processing: true }]);
        if (path !== "/v1/chat/completions") return new Response("", { status: 404 });
        await new Promise((resolve) => setTimeout(resolve, 150));
        return Response.json({ choices: [{ message: { content: "ok" } }] });
      },
    });
    try {
      expect(await measureProviderConcurrency("http://127.0.0.1:43288/v1", "m", { probes: 3 })).toBe(3);
    } finally {
      server.stop();
    }
  });

  test("a provider that declares nothing and is not local is left unknown", async () => {
    // Nothing listening on 43299: the declared probe fails fast, and measuring
    // is off by request.
    expect(await detectBatchCapability("http://127.0.0.1:43299/v1", "m", { measure: false })).toEqual({
      parallel: 0,
      parked: 0,
      method: "unknown",
    });
  });

  test("the busiest moment the server reports busy is the answer", async () => {
    let busy = 0;
    let peak = 0;
    const server = Bun.serve({
      port: 43282,
      fetch: async (req) => {
        const path = new URL(req.url).pathname;
        if (path === "/slots") {
          return Response.json([
            { id: 0, is_processing: busy >= 1 },
            { id: 1, is_processing: busy >= 2 },
            { id: 2, is_processing: busy >= 3 },
          ]);
        }
        if (path !== "/v1/chat/completions") return new Response("", { status: 404 });
        busy += 1;
        peak = Math.max(peak, busy);
        await new Promise((resolve) => setTimeout(resolve, 150));
        busy -= 1;
        return Response.json({ choices: [{ message: { content: "ok" } }] });
      },
    });
    try {
      expect(await measureProviderConcurrency("http://127.0.0.1:43282/v1", "m", { probes: 3 })).toBe(3);
      expect(peak).toBe(3);
    } finally {
      server.stop();
    }
  });

  test("a server that reports one busy slot at a time measures as one", async () => {
    let busy = 0;
    let tail: Promise<unknown> = Promise.resolve();
    const server = Bun.serve({
      port: 43283,
      fetch: (req) =>
        new Promise<Response>((resolve) => {
          const path = new URL(req.url).pathname;
          if (path === "/slots") {
            resolve(Response.json([{ id: 0, is_processing: busy > 0 }]));
            return;
          }
          if (path !== "/v1/chat/completions") {
            resolve(new Response("", { status: 404 }));
            return;
          }
          // One slot: each request waits for the one before it to finish.
          tail = tail.then(async () => {
            busy += 1;
            await new Promise((done) => setTimeout(done, 60));
            busy -= 1;
            resolve(Response.json({ choices: [{ message: { content: "ok" } }] }));
          });
        }),
    });
    try {
      expect(await measureProviderConcurrency("http://127.0.0.1:43283/v1", "m", { probes: 3 })).toBe(1);
    } finally {
      server.stop();
    }
  });

  test("a server that publishes no per-slot state falls back to timing", async () => {
    let tail: Promise<unknown> = Promise.resolve();
    const queued = Bun.serve({
      port: 43286,
      fetch: (req) =>
        new Promise<Response>((resolve) => {
          if (new URL(req.url).pathname !== "/v1/chat/completions") {
            resolve(new Response("", { status: 404 }));
            return;
          }
          tail = tail.then(async () => {
            await new Promise((done) => setTimeout(done, 50));
            resolve(Response.json({ choices: [{ message: { content: "ok" } }] }));
          });
        }),
    });
    const overlapped = Bun.serve({
      port: 43287,
      fetch: async (req) => {
        if (new URL(req.url).pathname !== "/v1/chat/completions") return new Response("", { status: 404 });
        await new Promise((resolve) => setTimeout(resolve, 50));
        return Response.json({ choices: [{ message: { content: "ok" } }] });
      },
    });
    try {
      expect(await measureProviderConcurrency("http://127.0.0.1:43286/v1", "m", { probes: 3 })).toBe(1);
      expect(await measureProviderConcurrency("http://127.0.0.1:43287/v1", "m", { probes: 3 })).toBe(3);
    } finally {
      queued.stop();
      overlapped.stop();
    }
  });
});
