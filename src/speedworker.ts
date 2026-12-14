/**
 * Speed ticker: a worker thread that turns token samples into the tok/s
 * figures shown in the status bar. The main thread pushes
 * { tokens, elapsedMs, seq } samples while the model streams; this thread
 * computes two numbers and posts them back throttled to one update per
 * MIN_INTERVAL_MS:
 *
 *   speed    — average over the whole request (tokens / time since the
 *              first token), the figure comparable with the engine's own
 *              reported rate;
 *   realtime — throughput over the last WINDOW_MS only, so bursts and
 *              stalls show up immediately instead of being smoothed away.
 *
 * Samples carry a request sequence number (`seq`): when it changes the
 * tracker starts fresh, so tool-call gaps between provider requests never
 * drag the numbers down. A `final` sample bypasses the throttle, and a
 * `stop` message flushes the newest pending sample and closes the port, so
 * the last number of a turn always lands before the worker exits.
 */
import { parentPort } from "node:worker_threads";

interface SpeedSample {
  tokens: number;
  elapsedMs: number;
  seq: number;
  final?: boolean;
}

interface StopMessage {
  stop: true;
}

type WorkerMessage = SpeedSample | StopMessage;

interface SpeedUpdate {
  /** Average over the whole request. */
  speed: number;
  /** Throughput over the recent window. */
  realtime: number;
  final: boolean;
}

export const WINDOW_MS = 2_000;
const MIN_INTERVAL_MS = 100;

/**
 * Pure tracker (exported for tests): feed it samples, it returns both
 * speed figures. The window keeps the oldest sample still inside
 * WINDOW_MS plus the newest, so realtime reflects recent throughput.
 */
export class SpeedTracker {
  private seq = -1;
  private ring: { t: number; tokens: number }[] = [];

  add(sample: SpeedSample): SpeedUpdate {
    if (sample.seq !== this.seq) {
      this.seq = sample.seq;
      this.ring = [];
    }
    this.ring.push({ t: sample.elapsedMs, tokens: sample.tokens });
    const cutoff = sample.elapsedMs - WINDOW_MS;
    // Drop samples older than the window, keeping the first one at or
    // after the edge as the baseline for the delta.
    let i = 0;
    while (i < this.ring.length - 1 && this.ring[i].t < cutoff) i += 1;
    if (i > 0) this.ring = this.ring.slice(i);

    const first = this.ring[0];
    const last = this.ring[this.ring.length - 1];
    const average = last.tokens / Math.max(0.05, last.t / 1000);
    const span = last.t - first.t;
    const realtime =
      span >= 250
        ? (last.tokens - first.tokens) / (span / 1000)
        : average;
    return { speed: average, realtime, final: Boolean(sample.final) };
  }
}

let lastEmittedAt = 0;
let pending: SpeedSample | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const tracker = new SpeedTracker();

function emit(sample: SpeedSample): void {
  lastEmittedAt = Date.now();
  pending = null;
  const update = tracker.add(sample);
  parentPort?.postMessage(update);
}

function clearTimer(): void {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
}

parentPort?.on("message", (message: WorkerMessage) => {
  if ((message as StopMessage).stop) {
    const last = pending;
    clearTimer();
    if (last) emit(last);
    parentPort?.close();
    return;
  }

  const sample = message as SpeedSample;

  if (sample.final) {
    clearTimer();
    emit(sample);
    return;
  }

  // The very first samples divide a handful of tokens by a few dozen ms
  // (the 50ms floor), which reads as a huge optimistic spike. Wait until
  // there is a real time base before showing anything.
  if (sample.elapsedMs < 250) return;

  const wait = MIN_INTERVAL_MS - (Date.now() - lastEmittedAt);
  if (wait <= 0) {
    clearTimer();
    emit(sample);
    return;
  }

  // Coalesce: keep only the newest sample and emit it when the window closes.
  pending = sample;
  if (!timer) {
    timer = setTimeout(() => {
      timer = null;
      const next = pending;
      if (next) emit(next);
    }, wait);
    const maybeUnref = timer as unknown as { unref?: () => void };
    if (typeof maybeUnref.unref === "function") maybeUnref.unref();
  }
});
