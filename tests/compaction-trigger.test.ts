import { describe, expect, test } from "bun:test";
import { compactTriggerTokensFor } from "../src/config";

// Shared defaults mirroring the shipped config defaults.
const base = { compactTriggerPercent: 80, compactTriggerTokens: 0, contextReserve: 2048 };
const at = (w: number, over: Partial<Parameters<typeof compactTriggerTokensFor>[0]> = {}) =>
  compactTriggerTokensFor({ ...base, maxContext: w, ...over });

describe("compactTriggerTokensFor", () => {
  test("the configured percent IS the trigger, at every window size", () => {
    // No log-grace curve anymore: what the settings say is where compaction
    // runs, whether the window is 16k or a million.
    for (const w of [16384, 32768, 65536, 131072, 262144, 524288, 1048576]) {
      expect(at(w)).toBe(Math.min(Math.floor(w * 0.8), w - 2048));
    }
  });
  test("the percent is honored exactly, not a floor the trigger rides past", () => {
    // The old curve pushed a 524k window to ~97% (507,892). At 80% the edge
    // is 419,430: the headroom the user configured is really left over.
    expect(at(524288)).toBe(419430);
    expect(at(524288, { compactTriggerPercent: 50 })).toBe(262144);
    expect(at(524288, { compactTriggerPercent: 95 })).toBe(498073);
    expect(at(524288, { compactTriggerPercent: 1 })).toBe(5242);
  });
  test("still never triggers past 100%", () => {
    expect(at(524288, { compactTriggerPercent: 100 })).toBe(524288 - 2048);
    expect(at(524288, { compactTriggerPercent: 99, compactTriggerTokens: 999_999_999 })).toBe(524288 - 2048);
  });
  test("the reply reserve is the one thing that can move the edge", () => {
    // When the percent leaves less than contextReserve for the reply, the
    // reserve clamp wins: the trigger never eats into the reply budget.
    expect(at(8192)).toBe(8192 - 2048);
    expect(at(8192, { contextReserve: 1024 })).toBe(Math.floor(8192 * 0.8));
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
