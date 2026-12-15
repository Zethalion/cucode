/**
 * The global parallel-task budget.
 *
 * Every running task — a file tool call, an MCP call, a live shell job —
 * occupies one slot, whatever its kind: the cap counts all of them
 * together. A task that arrives while all slots are busy stacks in a FIFO
 * queue and starts as soon as one frees; inference never waits on the
 * queue, because backgrounded shells hold their slot across steps and the
 * turn loop only awaits its own calls.
 *
 * Dependency-free so shell.ts, tools.ts and main.ts can all share it.
 */

export const MAX_PARALLEL_TASKS = 16;

export class TaskSlots {
  private running = 0;
  private queue: Array<() => void> = [];

  constructor(readonly limit: number) {}

  /** Snapshot for status lines and tests. */
  stats(): { running: number; queued: number } {
    return { running: this.running, queued: this.queue.length };
  }

  /**
   * Take a slot (waiting in the queue if all are busy), run `fn`, release
   * the slot when it settles. Rejections pass through untouched.
   */
  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }

  /** Reserve a slot now; returns the release callback. */
  acquire(): Promise<() => void> {
    return new Promise((resolve) => {
      const grant = () => {
        this.running += 1;
        resolve(() => this.release());
      };
      if (this.running < this.limit) grant();
      else this.queue.push(grant);
    });
  }

  private release(): void {
    this.running -= 1;
    const next = this.queue.shift();
    if (next) next();
  }
}

/** The one budget every tool call and shell job shares. */
export const TOOL_SLOTS = new TaskSlots(MAX_PARALLEL_TASKS);
