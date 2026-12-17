import { expect, test } from "bun:test";
import {
  appendTurnSample,
  buildStatsRows,
  summarizeTurnStats,
  type TurnSample,
} from "../src/stats";

const base = (over: Partial<TurnSample>): TurnSample => ({
  at: 0,
  promptTokens: 1000,
  completionTokens: 500,
  promptMs: 2000,
  decodeMs: 25000,
  ttftMs: 2000,
  prefillTps: 500,
  decodeTps: 20,
  cacheHit: null,
  cachedTokens: null,
  ...over,
});

test("summaries average and peak across samples", () => {
  const s = summarizeTurnStats([
    base({}),
    base({ prefillTps: 900, decodeTps: 40, ttftMs: 1000 }),
  ]);
  expect(s.count).toBe(2);
  expect(s.avgPrefill).toBe(700);
  expect(s.peakPrefill).toBe(900);
  expect(s.avgDecode).toBe(30);
  expect(s.peakDecode).toBe(40);
  expect(s.avgTtft).toBe(1500);
  expect(s.maxTtft).toBe(2000);
  expect(s.promptTokens).toBe(2000);
  expect(s.completionTokens).toBe(1000);
  // every request: 1500 tokens over 27000 ms -> ~56 token/s combined
  expect(Math.round(s.avgTotal ?? 0)).toBe(56);
  expect(Math.round(s.peakTotal ?? 0)).toBe(56);
});

test("cache hits: most recent plus token-weighted average", () => {
  const s = summarizeTurnStats([
    base({ cacheHit: 0.8, cachedTokens: 800 }),
    base({ cacheHit: 0.5, cachedTokens: 500 }),
  ]);
  expect(s.lastCacheHit).toBe(0.5);
  expect(s.avgCacheHit).toBeCloseTo(0.65);
  // providers that only report a ratio fall back to the plain average
  const r = summarizeTurnStats([base({ cacheHit: 0.4, cachedTokens: null })]);
  expect(r.avgCacheHit).toBe(0.4);
});

test("empty samples produce dashes everywhere", () => {
  const s = summarizeTurnStats([]);
  expect(s.count).toBe(0);
  expect(s.avgPrefill).toBeNull();
  expect(s.avgCacheHit).toBeNull();
  const rows = buildStatsRows({ turnSamples: [], tokensUsed: 0 });
  expect(rows.every((r) => typeof r === "string")).toBe(true);
  expect(rows.some((r) => r.includes("—"))).toBe(true);
});

test("the sample ring trims to the newest 500", () => {
  const st = { turnSamples: [] as TurnSample[] };
  for (let i = 0; i < 505; i += 1) appendTurnSample(st, base({ at: i }));
  expect(st.turnSamples.length).toBe(500);
  expect(st.turnSamples[0].at).toBe(5);
});

test("popup rows carry the headline figures", () => {
  const rows = buildStatsRows({ turnSamples: [base({})], tokensUsed: 12345 });
  expect(rows.some((r) => r.includes("prefill avg") && r.includes("500 t/s"))).toBe(true);
  expect(rows.some((r) => r.includes("decode peak") && r.includes("20 t/s"))).toBe(true);
  expect(rows.some((r) => r.includes("ctx used") && r.includes("12,345"))).toBe(true);
});
