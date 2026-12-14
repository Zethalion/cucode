/**
 * Speed ticker: a worker thread that turns token samples into the tok/s figure
 * shown in the status bar. The main thread pushes { tokens, elapsedMs } samples
 * while the model streams; this thread does the division and throttles emissions
 * to one update per MIN_INTERVAL_MS, so the readout refreshes at a steady pace
 * regardless of how bursty the token stream is. A `final` sample bypasses the
 * throttle, and a `stop` message flushes the newest pending sample and closes
 * the port, so the last number of a turn always lands before the worker exits.
 */
import { parentPort } from "node:worker_threads";

interface SpeedSample {
  tokens: number;
  elapsedMs: number;
  final?: boolean;
}

interface StopMessage {
  stop: true;
}

type WorkerMessage = SpeedSample | StopMessage;

interface SpeedUpdate {
  speed: number;
  final: boolean;
}

const MIN_INTERVAL_MS = 100;

let lastEmittedAt = 0;
let pending: SpeedSample | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

function computeSpeed(sample: SpeedSample): number {
  const seconds = Math.max(0.05, sample.elapsedMs / 1000);
  return sample.tokens / seconds;
}

function emit(sample: SpeedSample): void {
  lastEmittedAt = Date.now();
  pending = null;
  const update: SpeedUpdate = { speed: computeSpeed(sample), final: Boolean(sample.final) };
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
