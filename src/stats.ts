// Session statistics: per-request performance samples and the text rows
// behind the ctx status-bar popup. The turn loop records one sample per
// finished request (provider timings when present, our measurements
// otherwise). Aggregation stays pure; the optional global wall-time rows read
// the persistent store only when a provider and model are supplied.

import {
  readWallTimeStats,
  summarizeWallTime,
  wallTimeEntryFor,
} from "./walltime";

export interface TurnSample {
  /** Wall-clock ms at request completion (Date.now). */
  at: number;
  /** Prompt tokens as reported by the provider. */
  promptTokens: number | null;
  /** Completion tokens as reported by the provider. */
  completionTokens: number | null;
  /** Prefill duration in ms: the engine's prompt_ms, else measured TTFT. */
  promptMs: number | null;
  /** Decode duration in ms: the engine's predicted_ms, else measured. */
  decodeMs: number | null;
  /** Measured time to first token, ms. */
  ttftMs: number | null;
  /** Prefill throughput in tok/s: engine prompt_per_second, else derived. */
  prefillTps: number | null;
  /** Decode throughput in tok/s: engine predicted_per_second, else measured. */
  decodeTps: number | null;
  /** Share of the prompt served from the provider's prefix cache, 0..1. */
  cacheHit: number | null;
  /** Absolute cached prompt tokens, when the provider reports a count. */
  cachedTokens: number | null;
}

/** Longest per-tab sample list kept; the oldest entries roll off the front. */
const SAMPLE_CAP = 500;

/** Record one finished request; trims to the newest SAMPLE_CAP samples. */
export function appendTurnSample(
  st: { turnSamples: TurnSample[] },
  sample: TurnSample,
): void {
  st.turnSamples.push(sample);
  if (st.turnSamples.length > SAMPLE_CAP) st.turnSamples.shift();
}

export interface StatSummary {
  count: number;
  windowMs: number;
  avgPrefill: number | null;
  peakPrefill: number | null;
  avgDecode: number | null;
  peakDecode: number | null;
  avgTotal: number | null;
  peakTotal: number | null;
  avgTtft: number | null;
  maxTtft: number | null;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
  lastCacheHit: number | null;
  avgCacheHit: number | null;
}

function avg(values: (number | null)[]): number | null {
  let sum = 0;
  let n = 0;
  for (const v of values) {
    if (v !== null && Number.isFinite(v)) {
      sum += v;
      n += 1;
    }
  }
  return n > 0 ? sum / n : null;
}

function peak(values: (number | null)[]): number | null {
  let best: number | null = null;
  for (const v of values) {
    if (v !== null && Number.isFinite(v) && (best === null || v > best)) best = v;
  }
  return best;
}

/** Average and peak figures over the recorded request samples. */
export function summarizeTurnStats(samples: TurnSample[]): StatSummary {
  const prefill: (number | null)[] = [];
  const decode: (number | null)[] = [];
  const total: (number | null)[] = [];
  const ttft: (number | null)[] = [];
  let promptTokens = 0;
  let completionTokens = 0;
  let cachedTokens = 0;
  let lastCacheHit: number | null = null;
  let hitSum = 0;
  let hitCount = 0;
  for (const s of samples) {
    prefill.push(s.prefillTps);
    decode.push(s.decodeTps);
    ttft.push(s.ttftMs);
    const pt = s.promptTokens ?? 0;
    const ct = s.completionTokens ?? 0;
    promptTokens += pt;
    completionTokens += ct;
    if (s.cachedTokens !== null && s.cachedTokens > 0) cachedTokens += s.cachedTokens;
    const ms = (s.promptMs ?? s.ttftMs ?? 0) + (s.decodeMs ?? 0);
    total.push(ms > 0 && pt + ct > 0 ? ((pt + ct) / ms) * 1000 : null);
    if (s.cacheHit !== null && Number.isFinite(s.cacheHit)) {
      lastCacheHit = s.cacheHit;
      hitSum += s.cacheHit;
      hitCount += 1;
    }
  }
  // Prefer the token-weighted session hit rate when absolute counts exist;
  // providers that only report a ratio fall back to the plain average.
  const weighted =
    promptTokens > 0 && cachedTokens > 0
      ? Math.min(1, cachedTokens / promptTokens)
      : null;
  const first = samples[0]?.at ?? 0;
  const last = samples[samples.length - 1]?.at ?? 0;
  return {
    count: samples.length,
    windowMs: samples.length > 1 ? Math.max(0, last - first) : 0,
    avgPrefill: avg(prefill),
    peakPrefill: peak(prefill),
    avgDecode: avg(decode),
    peakDecode: peak(decode),
    avgTotal: avg(total),
    peakTotal: peak(total),
    avgTtft: avg(ttft),
    maxTtft: peak(ttft),
    promptTokens,
    completionTokens,
    cachedTokens,
    lastCacheHit,
    avgCacheHit: weighted ?? (hitCount > 0 ? hitSum / hitCount : null),
  };
}

const tpsText = (v: number | null): string =>
  v === null ? "—" : `${Math.round(v).toLocaleString("en-US")} t/s`;
const msText = (v: number | null): string =>
  v === null
    ? "—"
    : v >= 1000
      ? `${(v / 1000).toFixed(2)} s`
      : `${Math.round(v)} ms`;
const numText = (v: number | null): string =>
  v === null || !Number.isFinite(v) ? "—" : Math.round(v).toLocaleString("en-US");
const pctText = (v: number | null): string =>
  v === null ? "—" : `${Math.round(v * 100)}%`;
const spanText = (ms: number): string => {
  if (ms <= 0) return "—";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`;
};

const statRow = (label: string, value: string): string =>
  `${label}:`.padEnd(14) + value.padStart(11);

/**
 * Plain-text performance rows shared by the compact popup and full Stats
 * view: request count, session span, average and peak prefill, decode and
 * combined throughput, first-token latency, token sums and prefix-cache hit
 * rates. The full view adds session metadata and lifetime totals separately.
 */
export function buildStatsRows(st: {
  turnSamples: TurnSample[];
  tokensUsed: number;
  providerUrl?: string;
  model?: string;
  wallTimeFile?: string;
}): string[] {
  const s = summarizeTurnStats(st.turnSamples);
  const rows = [
    statRow("requests", numText(s.count)),
    statRow("span", spanText(s.windowMs)),
    statRow("prefill avg", tpsText(s.avgPrefill)),
    statRow("prefill peak", tpsText(s.peakPrefill)),
    statRow("decode avg", tpsText(s.avgDecode)),
    statRow("decode peak", tpsText(s.peakDecode)),
    statRow("total avg", tpsText(s.avgTotal)),
    statRow("total peak", tpsText(s.peakTotal)),
    statRow("1st tok avg", msText(s.avgTtft)),
    statRow("1st tok max", msText(s.maxTtft)),
    statRow("prompt tok", numText(s.promptTokens)),
    statRow("compl tok", numText(s.completionTokens)),
    statRow("cache last", pctText(s.lastCacheHit)),
    statRow("cache avg", pctText(s.avgCacheHit)),
    statRow("ctx used", numText(st.tokensUsed)),
  ];
  if (st.providerUrl && st.model) {
    const entries = readWallTimeStats(st.wallTimeFile);
    const current = wallTimeEntryFor(entries, st.providerUrl, st.model);
    const global = summarizeWallTime(entries);
    rows.push(
      statRow("last wall", msText(current?.lastMs ?? null)),
      statRow("pair wall avg", msText(current && current.count > 0 ? current.totalMs / current.count : null)),
      statRow("pair wall n", numText(current?.count ?? null)),
      statRow("global last", msText(global.latest?.lastMs ?? null)),
      statRow("global avg", msText(global.averageMs)),
      statRow("global n", numText(global.count)),
    );
  }
  return rows;
}

/** State needed by the full-size Stats tab, beyond the compact popup rows. */
export interface FullStatsState {
  turnSamples: TurnSample[];
  tokensUsed: number;
  session: { id: string; name: string; createdAt: string; updatedAt: string };
  messages: unknown[];
  entries: unknown[];
  pagedBase?: number;
  queue?: unknown[];
  pendingShell?: unknown[];
  genTokensTotal?: number;
  inferMsTotal?: number;
  mode?: string;
  streaming?: boolean;
}

/**
 * Full-size Stats-tab rows. The status-bar popup intentionally uses only
 * buildStatsRows; this view adds session identity, model/context, transcript
 * and queue counts, and lifetime generation totals.
 */
export function buildFullStatsRows(
  st: FullStatsState,
  config: { model: string; maxContext: number; providerUrl?: string; wallTimeFile?: string },
): string[] {
  return [
    statRow("session", st.session.name),
    statRow("id", st.session.id),
    statRow("created", st.session.createdAt),
    statRow("updated", st.session.updatedAt),
    statRow("model", config.model),
    ...(config.providerUrl ? [statRow("provider", config.providerUrl)] : []),
    statRow("max ctx", numText(config.maxContext)),
    statRow("mode", st.mode ?? "build"),
    statRow("status", st.streaming ? "streaming" : "idle"),
    statRow("messages", numText(st.messages.length)),
    statRow("entries", numText(st.entries.length)),
    statRow("paged", numText(st.pagedBase ?? 0)),
    statRow("queued", numText(st.queue?.length ?? 0)),
    statRow("pending shell", numText(st.pendingShell?.length ?? 0)),
    statRow("generated tok", numText(st.genTokensTotal ?? 0)),
    statRow("infer time", msText(st.inferMsTotal ?? 0)),
    ...buildStatsRows({
      ...st,
      providerUrl: config.providerUrl,
      model: config.model,
      wallTimeFile: config.wallTimeFile,
    }),
  ];
}
