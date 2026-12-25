// telemetry.ts: provider telemetry for the TUI (speed worker, context probe,
// release update check). Carved from main.ts in the main-split refactor.
// Telemetry for the TUI: the speed worker feeding the status row, the
// provider context-size probe, and the release update check. Moved
// verbatim from main.ts; the three arm/clear seams are the only logic
// that differs (state writes across module edges go through these calls).

import { state, tabs } from "./sessions";
import type { AppState } from "./main";
import { config, info, startModelDetection } from "./main";
import { drawNow, requestRender } from "./render";
import { appVersion, fetchLatestRelease, isNewer } from "./about";
import { estimateContextTokens, type ProviderTimings } from "./api";
import { saveConfig } from "./config";
import {
  detectContextSize,
  detectThinkingCapabilities,
  type ThinkingCapabilities,
} from "./provider";
import {
  delegationMode as providerDelegationMode,
  detectBatchCapability,
  workerBudget,
  type BatchCapability,
  type DelegationMode,
} from "./capacity";
import { debugCall } from "./debug";
import { sessionAverage } from "./speedworker";
import { Worker } from "node:worker_threads";

export let speedWorker: Worker | null = null;

// main.ts cleanup takes the worker handle once to terminate it on exit:
export function takeSpeedWorker(): Worker | null {
  const worker = speedWorker;
  speedWorker = null;
  return worker;
}
let speedWorkerBroken = false;
// The tab whose turn is currently feeding the speed worker; samples land on
// it even after the user switches tabs.
let speedTarget: AppState | null = null;
// The tab that owned the most recent turn. The worker's closing update is
// processed on a later tick than the turn's `finally` block, by which time
// speedTarget is already cleared, so the final numbers land here instead.
let lastSpeedTarget: AppState | null = null;

export function startSpeedWorker(): void {
  if (speedWorker || speedWorkerBroken) return;
  try {
    const worker = new Worker(new URL("./speedworker.ts", import.meta.url));
    worker.on("message", (update: { speed: number; realtime: number; final: boolean }) => {
      // Final values still apply after the turn ends: the worker's closing
      // update is processed after the turn's `finally` block cleared
      // speedTarget, so it lands on the tab that owned the turn. Interim
      // updates only apply while that turn is still streaming.
      const target = update.final ? speedTarget ?? lastSpeedTarget : speedTarget;
      if (!target || (!target.streaming && !update.final)) return;
      // The provider's own decode rate beats our estimate-based one.
      if (!target.speedFromEngine) target.speed = update.speed;
      target.speedLive = update.realtime;
      if (target === state) requestRender();
    });
    worker.on("error", () => {
      speedWorkerBroken = true;
      if (speedWorker === worker) speedWorker = null;
      worker.terminate().catch(() => {});
    });
    worker.on("exit", () => {
      if (speedWorker === worker) speedWorker = null;
    });
    const maybeUnref = worker as unknown as { unref?: () => void };
    if (typeof maybeUnref.unref === "function") maybeUnref.unref();
    speedWorker = worker;
  } catch {
    speedWorkerBroken = true;
  }
}

/** Ask the worker to flush its last sample and exit; terminate is the backstop. */
export function stopSpeedWorker(): void {
  const worker = speedWorker;
  speedWorker = null;
  if (!worker) return;
  try {
    worker.postMessage({ stop: true });
  } catch {
    worker.terminate().catch(() => {});
    return;
  }
  const guard = setTimeout(() => worker.terminate().catch(() => {}), 500);
  const maybeUnref = guard as unknown as { unref?: () => void };
  if (typeof maybeUnref.unref === "function") maybeUnref.unref();
}

/**
 * Push a speed sample to the worker (per-request + live figures) and refresh
 * the session average on this thread. `tokens` defaults to the request's
 * running estimate; the final sample passes the provider's exact count.
 *
 * Chunks land many times per second but the worker only emits every
 * MIN_INTERVAL_MS (100ms) and the status row cannot render faster either, so
 * non-final samples coalesce here: at most one postMessage per interval, with
 * the newest sample winning. The final sample never waits: it clears the
 * pending one and posts through immediately.
 */
const SPEED_POST_INTERVAL_MS = 100;
interface PendingSpeedPost {
  st: AppState;
  tokens: number;
  elapsedMs: number;
  seq: number;
}
let pendingSpeedPost: PendingSpeedPost | null = null;
let speedPostTimer: ReturnType<typeof setTimeout> | null = null;
let lastSpeedPostAt = 0;

function postToWorker(
  tokens: number,
  elapsedMs: number,
  seq: number,
  final: boolean,
): void {
  if (!speedWorker) return;
  try {
    speedWorker.postMessage({ tokens, elapsedMs, seq, final });
  } catch {
    speedWorkerBroken = true;
    stopSpeedWorker();
  }
}

function flushSpeedPost(): void {
  if (speedPostTimer) {
    clearTimeout(speedPostTimer);
    speedPostTimer = null;
  }
  const pending = pendingSpeedPost;
  if (!pending) return;
  pendingSpeedPost = null;
  lastSpeedPostAt = performance.now();
  postToWorker(pending.tokens, pending.elapsedMs, pending.seq, false);
  // The session average is main-thread math: only this thread owns the
  // session totals (and folds the provider's exact timings into them), so
  // the worker's per-request numbers can never clobber it.
  pending.st.speedSession = sessionAverage(
    pending.st.genTokensTotal,
    pending.st.inferMsTotal,
    pending.tokens,
    pending.elapsedMs,
  );
  if (speedWorker) return;
  // Workerless fallback: compute the figures here, redraw once per flush.
  const computed = pending.tokens / Math.max(0.05, pending.elapsedMs / 1000);
  pending.st.speed = computed;
  pending.st.speedLive = computed;
  requestRender();
}

export function postSpeedSample(final: boolean, st: AppState = state, tokens: number = st.outputTokens): void {
  if (st.firstTokenAt === null) return;
  const elapsedMs = performance.now() - st.firstTokenAt;

  if (final) {
    // The exact end-of-request numbers supersede any coalesced sample.
    pendingSpeedPost = null;
    if (speedPostTimer) {
      clearTimeout(speedPostTimer);
      speedPostTimer = null;
    }
    lastSpeedPostAt = performance.now();
    postToWorker(tokens, elapsedMs, st.stepIndex, true);
    st.speedSession = sessionAverage(st.genTokensTotal, st.inferMsTotal, tokens, elapsedMs);
    if (speedWorker) return;
    const computed = tokens / Math.max(0.05, elapsedMs / 1000);
    st.speed = computed;
    st.speedLive = computed;
    return;
  }

  pendingSpeedPost = { st, tokens, elapsedMs, seq: st.stepIndex };
  const wait = SPEED_POST_INTERVAL_MS - (performance.now() - lastSpeedPostAt);
  if (wait <= 0) {
    flushSpeedPost();
  } else if (!speedPostTimer) {
    speedPostTimer = setTimeout(() => {
      speedPostTimer = null;
      flushSpeedPost();
    }, wait);
    speedPostTimer.unref?.();
  }
}

/**
 * Fold the finished provider request into the session speed totals, so the
 * status bar's avg readout is a statistic over the whole session instead of
 * the last request: every generated token over the total time the model
 * spent generating. The engine's own numbers win when it reports them (exact
 * decode time); otherwise the measured first-token-to-last-token window and
 * our token estimate are used. Requests that only streamed a tool call never
 * fire onContent, so the stream's first delta is the fallback window start.
 * Tool rounds, prefill and idle time stay out of the denominator on purpose.
 */
export function foldRequestSpeed(
  st: AppState,
  tokens: number,
  timings?: ProviderTimings,
  firstDeltaAt?: number,
): void {
  if (st.speedCommitted || tokens <= 0) return;
  const windowStart = st.firstTokenAt ?? firstDeltaAt ?? null;
  const decodeMs =
    timings?.predictedMs && timings.predictedMs > 0
      ? timings.predictedMs
      : windowStart !== null
        ? performance.now() - windowStart
        : 0;
  if (decodeMs <= 0) return;
  st.speedCommitted = true;
  st.genTokensTotal += tokens;
  st.inferMsTotal += decodeMs;
  st.speedSession = sessionAverage(st.genTokensTotal, st.inferMsTotal, 0, 0);
}
export let updateCheck: { status: "checking" | "current" | "newer" | "none" | "failed" } = {
  status: "checking",
};
let updateLatest = "";

export function updateText(): string {
  switch (updateCheck.status) {
    case "checking":
      return "checking GitHub…";
    case "current":
      return `up to date (v${updateLatest || appVersion()})`;
    case "newer":
      return `NEW v${updateLatest} (you have v${appVersion()})`;
    case "none":
      return "no releases published yet";
    case "failed":
      return "check failed (offline?)";
  }
}
export async function startContextDetection(): Promise<void> {
  const probedUrl = config.providerUrl;
  // Adopt the served model first so batch/thinking probes name the model the
  // provider actually runs, not the stale configured id.
  await startModelDetection();
  await Promise.all([
    detectContextSize(probedUrl).then((size) => {
      // The URL may have moved on while the probe was in flight.
      if (!size || config.providerUrl !== probedUrl) return;
      if (size === config.maxContext) return;
      config.maxContext = size;
      saveConfig(config);
      state.tokensUsed = estimateContextTokens(state.messages);
      // A menu left open shows the detected number instead of the old one.
      const field = state.menu?.groups
        .flatMap((g) => g.fields)
        .find((f) => f.key === "maxContext");
      if (field) field.value = String(size);
      info(`Context size detected from provider: ${size} tokens.`);
      drawNow();
    }),
    startBatchDetection(),
  ]);
}

/**
 * Provider capability detected at startup and on provider change: how many
 * conversations the server decodes at once, and how many it parks between
 * turns. Delegation to subagents is gated on both - on a one-slot engine with
 * nothing parked, a second request costs the main conversation its whole
 * prompt, which is more than the delegated work saves.
 */
export let batchCapability: BatchCapability | null = null;

/** How the numbers were learned, for the status line and the delegation guard. */
export function batchMethodText(): string {
  const cap = batchCapability;
  if (!cap) {
    return config.providerParallel > 0 || config.providerParked > 0
      ? `${config.providerParallel} at a time, ${config.providerParked} parked (set)`
      : "not detected";
  }
  return `${cap.parallel} at a time, ${cap.parked} parked (${cap.method})`;
}

/** Whether work may be delegated to a second conversation at all. */
export function delegationMode(): DelegationMode {
  return providerDelegationMode(batchCapability ?? { parallel: config.providerParallel, parked: config.providerParked });
}

/**
 * Conversations a delegation layer may occupy. The provider's limit minus this
 * thread: a server that decodes four hands out three, and a server that decodes
 * one hands out none - parked caches or not.
 */
export function delegationSlots(): number {
  return workerBudget(batchCapability ?? { parallel: config.providerParallel, parked: config.providerParked });
}

export function startBatchDetection(): void {
  const probedUrl = config.providerUrl;
  const probedModel = config.model.trim();
  void detectBatchCapability(probedUrl, probedModel).then((cap) => {
    // The provider or model may have moved on while the probe was in flight.
    if (config.providerUrl !== probedUrl) return;
    batchCapability = cap;
    const changed =
      cap.parallel !== config.providerParallel ||
      cap.parked !== config.providerParked ||
      cap.method !== config.providerBatchMethod;
    config.providerParallel = cap.parallel;
    config.providerParked = cap.parked;
    config.providerBatchMethod = cap.method;
    if (!changed) return;
    saveConfig(config);
    const mode = providerDelegationMode(cap);
    info(
      mode === "batch"
        ? `Provider decodes ${cap.parallel} conversations at once: ${workerBudget(cap)} subagent slot(s) beside this one.`
        : cap.parked >= 2
          ? `Provider decodes one conversation at a time. It parks ${cap.parked} caches, which saves a re-read but fills no slot: subagents stay off until it decodes two.`
          : cap.parallel === 1
            ? "Provider decodes one conversation and parks no caches: subagents stay off - a second request would drop this session's cache."
            : "Provider batch capability unknown: subagents stay off until it is measured.",
    );
    drawNow();
  });
}

/** Thinking capabilities detected from the provider at startup/model change. */
export let thinkingCapabilities: ThinkingCapabilities | null = null;

export function thinkingAllowedValues(caps: ThinkingCapabilities | null): string[] {
  if (!caps) return ["auto", "none", "low", "medium", "high", "max"];
  const values = ["auto"];
  if (caps.supportsThinkingToggle) values.push("none");
  for (const level of caps.levels) values.push(level);
  return [...new Set(values)];
}

export async function startThinkingDetection(): Promise<void> {
  const probedUrl = config.providerUrl;
  const probedModel = config.model.trim();
  const caps = await detectThinkingCapabilities(probedUrl);
  if (!caps || config.providerUrl !== probedUrl) return;
  const served = caps.model?.trim();
  if (served && served !== probedModel) return;
  thinkingCapabilities = caps;
  const allowed = thinkingAllowedValues(caps);
  if (config.thinkingLevel !== "auto" && !allowed.includes(config.thinkingLevel)) {
    config.thinkingLevel = "auto";
    saveConfig(config);
    info(`Thinking level reset to auto: "${allowed.join(", ")}" are available on this provider.`);
  }
  debugCall(config, "config", "thinking_detected", {
    model: served ?? probedModel,
    levels: caps.levels,
    budgets: caps.budgets,
    defaultBudget: caps.defaultBudget,
    thinkingToggle: caps.supportsThinkingToggle,
    numericBudget: caps.supportsNumericBudget,
  });
  info(`Thinking levels detected for ${served ?? probedModel}: ${caps.levels.join(", ") || "none"}.`);
  drawNow();
}

let startupDetectionStarted = false;
let startupDetectionPromise: Promise<void> | null = null;

/**
 * Deferred provider detection. It runs only at the very start of a
 * conversation, in front of the first message sent to the provider, or on an
 * active model/provider change inside a session (which sends the complete
 * conversation anyway). Running it at a turn end would displace the parked KV
 * cache the title request relies on.
 *
 * A forced model-change run replaces the tracked promise, so the next turn
 * awaits it before sending its first message.
 */
export function startDeferredStartupDetection(force = false): Promise<void> {
  if (!force && startupDetectionStarted) {
    return startupDetectionPromise ?? Promise.resolve();
  }
  startupDetectionStarted = true;
  startupDetectionPromise = startContextDetection()
    .then(() => startThinkingDetection())
    .then(() => undefined);
  return startupDetectionPromise;
}

export function startUpdateCheck(): void {
  updateCheck = { status: "checking" };
  void fetchLatestRelease().then((result) => {
    if (result.status === "none") {
      // Reachable but nothing published: a fact, not a failure.
      updateCheck = { status: "none" };
    } else if (result.status === "error") {
      updateCheck = { status: "failed" };
    } else {
      updateLatest = result.tag.replace(/^v/, "");
      updateCheck = { status: isNewer(updateLatest, appVersion()) ? "newer" : "current" };
    }
    // A menu left open while the answer arrives shows it right away.
    const about = state.menu?.groups.find((g) => g.name === "About");
    const field = about?.fields.find((f) => f.label === "Updates");
    if (field) field.value = updateText();
    if (state.menu) drawNow();
  });
}


export function armSpeedTargets(st: AppState): void {
  speedTarget = st;
  lastSpeedTarget = st;
}

export function clearSpeedTargetIfOwned(st: AppState): void {
  if (speedTarget === st) speedTarget = null;
}
