import { describe, expect, test } from "bun:test";
import {
  contextProbeUrls,
  detectContextSize,
  extractContextSize,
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
