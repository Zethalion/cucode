import { describe, expect, test } from "bun:test";
import { SpeedTracker, WINDOW_MS, sessionAverage } from "../src/plugins/speedworker";
import { renderScreen } from "../src/ui";
import { loadConfig } from "../src/config";

describe("SpeedTracker", () => {
  test("average divides total tokens by total time", () => {
    const t = new SpeedTracker();
    const u = t.add({ tokens: 100, elapsedMs: 2_000, seq: 1 });
    expect(u.speed).toBeCloseTo(50, 1);
  });

  test("realtime uses only the recent window, not the whole run", () => {
    const t = new SpeedTracker();
    // A slow start (10 tokens in the first second), then accelerating.
    t.add({ tokens: 10, elapsedMs: 0, seq: 1 });
    t.add({ tokens: 11, elapsedMs: 1_000, seq: 1 });
    t.add({ tokens: 50, elapsedMs: 2_000, seq: 1 });
    const u = t.add({ tokens: 90, elapsedMs: 3_000, seq: 1 });
    // Average over everything: 90 / 3s = 30. The 2s window drops the
    // t=0 baseline: (90-11) / 2s = 39.5 — the recent, faster phase.
    expect(u.speed).toBeCloseTo(30, 1);
    expect(u.realtime).toBeCloseTo(39.5, 1);
  });

  test("a new request seq resets the clock", () => {
    const t = new SpeedTracker();
    t.add({ tokens: 500, elapsedMs: 10_000, seq: 1 });
    const u = t.add({ tokens: 10, elapsedMs: 200, seq: 2 });
    // Fresh request: 10 tokens / 0.2s, not dragged by the old 500/10.
    expect(u.speed).toBeCloseTo(50, 1);
    expect(u.realtime).toBeCloseTo(50, 1);
  });

  test("first sample falls back to the overall figure", () => {
    const t = new SpeedTracker();
    const u = t.add({ tokens: 5, elapsedMs: 30, seq: 1 });
    expect(u.realtime).toBe(u.speed);
  });

});

describe("session average", () => {
  test("spans every request of the session", () => {
    // Second request: 60 tokens in 2s, on top of 140 tokens over 10s already
    // folded in by the main thread. Per request: 60 / 2s = 30; over the
    // session: 200 / 12s = 16.7.
    expect(sessionAverage(140, 10_000, 60, 2_000)).toBeCloseTo(200 / 12, 1);
  });

  test("ignores the gaps between requests", () => {
    // A tool round or a thinking pause costs wall-clock time but no
    // generation time, so it must not drag the session average down: the
    // main thread only folds generation windows into sessionMs.
    expect(sessionAverage(90, 4_500, 30, 1_500)).toBeCloseTo(120 / 6, 1);
  });

  test("folded totals read back without a request in flight", () => {
    expect(sessionAverage(200, 3_000, 0, 0)).toBeCloseTo(66.7, 1);
  });
});

describe("provider timings", () => {
  test("streamChat surfaces llama.cpp timings from the final chunk", async () => {
    const encoder = new TextEncoder();
    const sse = (lines: string[]) =>
      new Response(encoder.encode(lines.join("\n") + "\n"), {
        headers: { "content-type": "text/event-stream" },
      });
    const server = Bun.serve({
      port: 43286,
      fetch: () =>
        sse([
          'data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}',
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":800,"completion_tokens":40,"total_tokens":840},"timings":{"prompt_ms":400,"prompt_per_second":2000.5,"predicted_ms":1000,"predicted_per_second":39.9}}',
          "data: [DONE]",
        ]),
    });
    try {
      const config = loadConfig();
      const { streamChat } = await import("../src/api");
      const result = await streamChat({
        config: { ...config, providerUrl: "http://127.0.0.1:43286/v1" },
        messages: [{ role: "user", content: "x" }],
        tools: [],
        signal: new AbortController().signal,
      } as any);
      expect(result.timings?.promptPerSecond).toBe(2000.5);
      expect(result.timings?.predictedPerSecond).toBe(39.9);
      expect(result.usage?.completion_tokens).toBe(40);
    } finally {
      server.stop();
    }
  });
});

describe("speed readout toggle", () => {
  const base = {
    cols: 100,
    rows: 30,
    config: loadConfig(),
    entries: [{ kind: "assistant", text: "hi" }],
    input: "",
    cursor: 0,
    speed: 40,
    usedTokens: 10,
    streaming: false,
    activeJobs: 0,
    scrollOffset: 0,
    queueCount: 0,
    confirm: null,
    filePopup: null,
    suggestions: null,
    statusNote: "",
    imagePopup: null,
    tabs: [{ kind: "session", label: "new", index: 0, active: true, streaming: false }],
    tabScroll: 0,
    sessionPopup: null,
    menu: null,
  } as any;

  const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

  test("avg mode shows the average and tags it", () => {
    const screen = renderScreen({ ...base, speedMode: "avg", speedLive: 99 });
    const status = strip(screen.lines[screen.lines.length - 1]);
    expect(status).toContain("40.0 tok/s avg");
    expect(status).not.toContain("99.0");
  });

  test("live mode shows the window speed and tags it", () => {
    const screen = renderScreen({ ...base, speedMode: "live", speedLive: 99 });
    const status = strip(screen.lines[screen.lines.length - 1]);
    expect(status).toContain("99.0 tok/s live");
  });

  test("avg mode prefers the session statistic over the last request", () => {
    const screen = renderScreen({
      ...base,
      speedMode: "avg",
      speed: 40,
      speedSession: 25,
    });
    const status = strip(screen.lines[screen.lines.length - 1]);
    expect(status).toContain("25.0 tok/s avg");
    expect(status).not.toContain("40.0");
  });

  test("the segment is a click region on the status row", () => {
    const screen = renderScreen({ ...base, speedMode: "avg" });
    const region = screen.clickRegions.find((r) => r.speedToggle);
    expect(region).toBeDefined();
    expect(region!.start).toBe(screen.lines.length);
    expect(region!.xStart).toBe(1);
    expect(region!.xEnd).toBeGreaterThanOrEqual(14);
  });
});
