import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildStatsRows } from "../src/stats";
import {
  readWallTimeStats,
  recordWallTime,
  summarizeWallTime,
  wallTimeEntryFor,
} from "../src/walltime";

function withStore(run: (file: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "cucode-walltime-"));
  try {
    run(join(dir, "walltime.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("wall time is aggregated globally per normalized provider and model", () => {
  withStore((file) => {
    recordWallTime({ providerUrl: "http://localhost:8080/v1/", model: " model-a ", wallMs: 1000, at: 10 }, file);
    recordWallTime({ providerUrl: "http://localhost:8080/v1", model: "model-a", wallMs: 3000, at: 30 }, file);
    recordWallTime({ providerUrl: "http://localhost:9090/v1", model: "model-b", wallMs: 4000, at: 40 }, file);

    const entries = readWallTimeStats(file);
    expect(entries).toHaveLength(2);
    const current = wallTimeEntryFor(entries, "http://localhost:8080/v1", "model-a");
    expect(current).toMatchObject({ count: 2, totalMs: 4000, lastMs: 3000, lastAt: 30 });
    const global = summarizeWallTime(entries);
    expect(global.count).toBe(3);
    expect(global.totalMs).toBe(8000);
    expect(global.averageMs).toBeCloseTo(8000 / 3);
    expect(global.latest?.model).toBe("model-b");
    expect(global.latest?.lastMs).toBe(4000);
  });
});

test("stats rows show the last response and current/global wall-time figures", () => {
  withStore((file) => {
    recordWallTime({ providerUrl: "http://localhost:8080/v1", model: "model-a", wallMs: 1000, at: 10 }, file);
    recordWallTime({ providerUrl: "http://localhost:8080/v1", model: "model-a", wallMs: 3000, at: 30 }, file);
    recordWallTime({ providerUrl: "http://localhost:9090/v1", model: "model-b", wallMs: 4000, at: 40 }, file);
    const rows = buildStatsRows({
      turnSamples: [],
      tokensUsed: 0,
      providerUrl: "http://localhost:8080/v1",
      model: "model-a",
      wallTimeFile: file,
    });
    expect(rows.some((row) => row.includes("last wall") && row.includes("3.00 s"))).toBe(true);
    expect(rows.some((row) => row.includes("pair wall avg") && row.includes("2.00 s"))).toBe(true);
    expect(rows.some((row) => row.includes("pair wall n") && row.includes("2"))).toBe(true);
    expect(rows.some((row) => row.includes("global last") && row.includes("4.00 s"))).toBe(true);
    expect(rows.some((row) => row.includes("global avg") && row.includes("2.67 s"))).toBe(true);
    expect(rows.some((row) => row.includes("global n") && row.includes("3"))).toBe(true);
  });
});

test("a missing or malformed store is empty and can be recreated", () => {
  withStore((file) => {
    expect(readWallTimeStats(file)).toEqual([]);
    writeFileSync(file, "not json", "utf8");
    expect(readWallTimeStats(file)).toEqual([]);
    expect(recordWallTime({ providerUrl: "http://localhost:8080/v1", model: "model-a", wallMs: 25 }, file)).not.toBeNull();
    expect(readWallTimeStats(file)).toHaveLength(1);
  });
});
