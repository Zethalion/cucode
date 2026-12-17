import { describe, expect, test } from "bun:test";
import { compactionGraceTokens, compactTriggerTokensFor } from "../src/config";

// Shared defaults mirroring the shipped config defaults.
const base = { compactTriggerPercent: 80, compactTriggerTokens: 0, contextReserve: 2048 };
const at = (w: number, over: Partial<Parameters<typeof compactTriggerTokensFor>[0]> = {}) =>
  compactTriggerTokensFor({ ...base, maxContext: w, ...over });

describe("compactionGraceTokens", () => {
  test("small windows pay the full percent cap", () => {
    // 20% of 16k = 3277 < the log term (~6.3k): linear cap wins.
    expect(compactionGraceTokens(16384, 20)).toBeCloseTo(0.2 * 16384, 0);
  });
  test("large windows saturate: grace grows logarithmically, not linearly", () => {
    const g = compactionGraceTokens(524288, 20);
    // 20% would be ~105k; the log curve must reserve a small fraction of it.
    expect(g).toBeGreaterThan(8192);
    expect(g).toBeLessThan(32768);
  });
  test("a 0% grace budget means no headroom at all", () => {
    expect(compactionGraceTokens(524288, 0)).toBe(0);
  });
});

describe("compactTriggerTokensFor", () => {
  test("default percent rule holds exactly on small windows", () => {
    // On windows smaller than the reserve budget, contextReserve (2048) is
    // worth more than 20% of the window, so the reserve clamp sets the edge.
    expect(at(8192)).toBe(8192 - 2048);
    expect(at(32768)).toBe(Math.floor(32768 * 0.8));
    expect(at(16384)).toBe(Math.floor(16384 * 0.8));
  });
  test("bigger windows ride closer to the real edge", () => {
    const ratios = [65536, 131072, 262144, 524288, 1048576].map((w) => at(w) / w);
    for (let i = 1; i < ratios.length; i++) expect(ratios[i]).toBeGreaterThan(ratios[i - 1]);
    expect(ratios[0]).toBeGreaterThan(0.8); // 64k climbs past the floor
    expect(ratios[0]).toBeLessThan(0.86);
    expect(at(524288) / 524288).toBeGreaterThan(0.96); // ~97% on half a million
    expect(at(1048576) / 1048576).toBeGreaterThan(0.98);
  });
  test("still never triggers past 100%", () => {
    expect(at(524288, { compactTriggerPercent: 100 })).toBe(524288 - 2048);
    expect(at(524288, { compactTriggerPercent: 99, compactTriggerTokens: 999_999_999 })).toBe(524288 - 2048);
  });
  test("percent is a floor: low values hold on small windows...",
      () => expect(at(8192, { compactTriggerPercent: 50 })).toBe(Math.floor(8192 * 0.5)));
  test("...but the grace curve may fire later than a very early percent", () => {
    expect(at(8192, { compactTriggerPercent: 10 })).toBeGreaterThan(Math.floor(8192 * 0.1));
    expect(at(65536, { compactTriggerPercent: 50 })).toBeGreaterThanOrEqual(Math.floor(65536 * 0.5));
  });
  test("explicit pin is a strict override, still clamped under maxContext - reserve", () => {
    expect(at(524288, { compactTriggerTokens: 48000 })).toBe(48000);
    expect(at(524288, { compactTriggerTokens: 700000 })).toBe(524288 - 2048);
    expect(at(524288, { compactTriggerTokens: 1 })).toBe(1);
    expect(at(524288, { compactTriggerTokens: 1, contextReserve: 1000 })).toBe(1);
  });
  test("reserve never goes negative on tiny windows", () => {
    expect(at(512, { contextReserve: 1024 })).toBeGreaterThanOrEqual(1);
  });
});
