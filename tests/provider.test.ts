import { describe, expect, test } from "bun:test";
import {
  extractModelName,
  modelProbeUrls,
} from "../src/provider";
import {
  contextProbeUrls,
  detectContextSize,
  detectThinkingCapabilities,
  extractContextSize,
  extractThinkingCapabilities,
} from "../src/plugins/providerCapability";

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

  test("reads the Qwen 3.8 reason_mods dialect (a list, not an efforts map)", () => {
    const template = `
{#- SET MANUALLY: set reasoning_effort='xxx' :: set enable_thinking=true or false -#}
{%- set reason_mods = ['xomni', 'omni', 'off', 'ultra', 'xhigh', 'medium', 'low', 'coder'] %}
{%- set default_effort_instruct = 'medium' %}
{%- set default_effort = 'xhigh' %}
{%- if resolved_reasoning_effort not in reason_mods %}{{- raise_exception('Unexpected reasoning effort') }}{%- endif %}
`;
    const caps = extractThinkingCapabilities({ chat_template: template, model_alias: "qwen3.8" });
    expect(caps).not.toBeNull();
    // The list IS the level set; the instruct default must not shadow the real one.
    expect(caps!.levels).toEqual(["xomni", "omni", "off", "ultra", "xhigh", "medium", "low", "coder"]);
    expect(caps!.defaultLevel).toBe("xhigh");
    expect(caps!.supportsThinkingToggle).toBe(true);
    expect(caps!.supportsNumericBudget).toBe(false);
    expect(caps!.defaultBudget).toBeNull();
  });

  test("the efforts mapping wins when a template carries both dialects", () => {
    const template = `
{%- set efforts = {'low': 50, 'high': 100} -%}
{%- set reason_mods = ['low', 'high', 'joker'] %}
{%- set default_effort = 'joker' %}
`;
    const caps = extractThinkingCapabilities({ chat_template: template });
    expect(caps!.levels).toEqual(["low", "high"]);
    expect(caps!.defaultLevel).toBeNull();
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
