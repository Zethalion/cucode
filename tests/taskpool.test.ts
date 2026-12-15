import { describe, expect, test } from "bun:test";
import { MAX_PARALLEL_TASKS, TaskSlots, TOOL_SLOTS } from "../src/taskpool";

describe("TaskSlots", () => {
  test("the global budget is 16 tasks, all kinds together", () => {
    expect(MAX_PARALLEL_TASKS).toBe(16);
    expect(TOOL_SLOTS.limit).toBe(16);
  });

  test("never more than the limit run at once, FIFO start order", async () => {
    const slots = new TaskSlots(3);
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];
    await Promise.all(
      [0, 1, 2, 3, 4, 5, 6].map((i) =>
        slots.run(async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          order.push(i);
          await new Promise((r) => setTimeout(r, 4));
          active -= 1;
          return i;
        }),
      ),
    );
    expect(maxActive).toBeLessThanOrEqual(3);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(slots.stats()).toEqual({ running: 0, queued: 0 });
  });

  test("a rejected task still releases its slot", async () => {
    const slots = new TaskSlots(1);
    await expect(
      slots.run(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(slots.stats()).toEqual({ running: 0, queued: 0 });
    expect(await slots.run(async () => 7)).toBe(7);
  });

  test("stats reports the stacked queue", async () => {
    const slots = new TaskSlots(1);
    let releaseFirst!: () => void;
    const gate = new Promise<void>((r) => {
      releaseFirst = r;
    });
    const a = slots.run(() => gate.then(() => "a"));
    const b = slots.run(async () => "b");
    // Acquire is synchronous: one running, one stacked.
    expect(slots.stats()).toEqual({ running: 1, queued: 1 });
    releaseFirst();
    expect(await a).toBe("a");
    expect(await b).toBe("b");
    expect(slots.stats()).toEqual({ running: 0, queued: 0 });
  });
});
