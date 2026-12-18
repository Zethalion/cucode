import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  flushInstanceRecord,
  liveInstancePids,
  noteSpawnedPid,
  pidAlive,
  registerInstancePid,
  setInstanceLineage,
  spawnedPids,
  unregisterInstancePid,
} from "../src/instances";

// The registry is read lazily, so pointing it at a temp dir here keeps the
// real ~/.cucode/pids untouched.
const dir = mkdtempSync(join(tmpdir(), "cucode-pids-"));
process.env.CUCODE_PID_DIR = dir;
const recordPath = (pid: number) => join(dir, `${pid}.pid`);

afterAll(() => {
  delete process.env.CUCODE_PID_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe("live-instance PID registry", () => {
  test("a registered instance is listed and self is always protected", () => {
    registerInstancePid();
    expect(readdirSync(dir)).toContain(`${process.pid}.pid`);
    expect(liveInstancePids().has(process.pid)).toBe(true);
    unregisterInstancePid();
    expect(readdirSync(dir)).toEqual([]);
    // Even unregistered, the reading process protects itself.
    expect(liveInstancePids().has(process.pid)).toBe(true);
  });

  test("a stale file from a dead instance is skipped and pruned", async () => {
    const dead = Bun.spawn(["bun", "-e", "0"], { stdout: "ignore", stderr: "ignore" });
    await dead.exited;
    expect(pidAlive(dead.pid)).toBe(false);
    writeFileSync(recordPath(dead.pid), JSON.stringify({ pid: dead.pid, spawned: [], lineage: [] }));
    expect(liveInstancePids().has(dead.pid)).toBe(false);
    expect(readdirSync(dir)).toEqual([]); // pruned, not just ignored
  });

  test("a damaged record still protects its live pid", () => {
    const live = Bun.spawn(["bun", "-e", "setTimeout(() => {}, 3000)"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      writeFileSync(recordPath(live.pid), "not json at all");
      expect(liveInstancePids().has(live.pid)).toBe(true);
    } finally {
      live.kill();
    }
  });

  test("recorded spawns and lineage mark an instance as ours", () => {
    registerInstancePid();
    // A live child of ours: recorded directly when the shell job started.
    const child = Bun.spawn(["bun", "-e", "setTimeout(() => {}, 3000)"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    // A leftover smoke-test cucode below that child: it is a registered
    // instance, but its recorded ancestry passes through our child.
    const leftover = Bun.spawn(["bun", "-e", "setTimeout(() => {}, 3000)"], {
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      noteSpawnedPid(child.pid);
      writeFileSync(
        recordPath(leftover.pid),
        JSON.stringify({
          pid: leftover.pid,
          startedAt: Date.now(),
          spawned: [],
          lineage: [child.pid, process.pid],
        }),
      );
      flushInstanceRecord(); // the debounced writer lands on a timer; the read must see it now
      expect(JSON.parse(readFileSync(recordPath(process.pid), "utf8")).spawned).toContain(child.pid);
      const spawned = spawnedPids();
      expect(spawned.has(child.pid)).toBe(true);
      expect(spawned.has(leftover.pid)).toBe(true); // resolved through the lineage
      // Ours is still a cucode window, and never counted as our own child.
      expect(liveInstancePids().has(leftover.pid)).toBe(true);
      expect(spawned.has(process.pid)).toBe(false);
      setInstanceLineage([child.pid]);
      flushInstanceRecord();
      expect(JSON.parse(readFileSync(recordPath(process.pid), "utf8")).lineage).toEqual([child.pid]);
    } finally {
      child.kill();
      leftover.kill();
      unregisterInstancePid();
    }
  });
});
