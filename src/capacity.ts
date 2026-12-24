/**
 * Provider capacity and the decisions built on it.
 *
 * The provider gives a limit: how many conversations it decodes at once, and how
 * many caches it parks between turns. That limit is the whole budget for running
 * a second conversation beside this one, so it is read from the running server -
 * never from a launch file, a model card or an operator's intent - and every
 * delegation choice below derives from it.
 *
 * Context-window and thinking-capability probing lives in provider.ts; this file
 * is only about how many conversations the server can hold.
 */


/**
 * What the server can do with more than one conversation at a time. Two
 * separate numbers, because servers publish two separate things and only one of
 * them is "batch":
 *
 *   parallel - conversations it reads and decodes at the same time. llama.cpp
 *              answers GET /slots with one entry per slot; some forks state
 *              n_parallel or slot_count on /props. When nothing is declared it
 *              is measured: three one-token requests fired together, timed
 *              against one fired alone.
 *   parked   - conversations whose KV cache it keeps between turns, so coming
 *              back costs no re-read (a Strata serve states this on /metrics as
 *              engine.conversation_cache_slots, with a byte budget).
 *
 * Measured on the live serve while writing this: /slots answered ONE entry
 * while /metrics stated four conversation cache slots. Reading those as one
 * number would have been wrong - the engine decodes one conversation at a time
 * and parks four.
 *
 * The distinction decides what delegation costs. With one decode slot and two
 * or more parked caches, a subagent runs after the main thread's turn and the
 * main conversation is parked, not forgotten. With one slot and nothing parked
 * - a Glimmer serve starts as `--parallel 1` with `paged_pages=0` - a second
 * request displaces the first one's cache and the next turn re-reads the whole
 * prompt: there, delegation costs more than the work it saves.
 */

/**
 * Keys that name how many conversations run at once, most specific first.
 * `batch_slots` leads because it is the number a Strata engine reports for
 * itself (`--batch N`), while `total_slots` on /props is the number the HTTP
 * server admits to - and those disagree on a live serve while writing this:
 * /props said 1, /metrics said batch_slots 2, and the engine's log said
 * "batch windows of up to 2 sequences". The engine's own field is the truth.
 */
const PARALLEL_KEYS = [
  "batch_slots",
  "parallel_slots",
  "decode_slots",
  "total_slots",
  "slot_count",
  "n_parallel",
  "max_slots",
  "n_slots",
  "parallel",
  "slots_total",
] as const;

/** Keys that name how many conversations' caches are kept between turns. */
const PARKED_KEYS = ["conversation_cache_slots", "parked_slots", "cache_slots", "prompt_cache_slots"] as const;

export interface BatchCapability {
  /** Conversations decoded at the same time. 0 = not learned. */
  parallel: number;
  /** Conversations whose cache is parked between turns. 0 = none, or unknown. */
  parked: number;
  /** How the numbers were learned. */
  method: "declared" | "timed" | "declared+timed" | "unknown";
}

/** What a delegation layer may do with this capability. */
export type DelegationMode = "batch" | "off";

/** Candidate capacity endpoints for a base like "http://127.0.0.1:8080/v1". */
export function batchProbeUrls(providerUrl: string): string[] {
  let url: URL;
  try {
    url = new URL(providerUrl);
  } catch {
    return [];
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return [];
  const origin = `${url.protocol}//${url.host}`;
  const base = providerUrl.replace(/\/+$/, "");
  return [...new Set([`${origin}/slots`, `${origin}/metrics`, `${origin}/props`, `${base}/metrics`, `${base}/props`])];
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

/** Walk a payload once, keeping the largest number found under any of `keys`. */
function numberUnder(json: unknown, keys: readonly string[], depth = 0): number | null {
  if (depth > 3 || json === null || typeof json !== "object") return null;
  if (Array.isArray(json)) {
    const found = json.map((item) => numberUnder(item, keys, depth + 1)).filter((n): n is number => n !== null);
    return found.length ? Math.max(...found) : null;
  }
  let best: number | null = null;
  for (const key of keys) {
    const value = positiveInt((json as Record<string, unknown>)[key]);
    if (value !== null && (best === null || value > best)) best = value;
  }
  for (const value of Object.values(json as Record<string, unknown>)) {
    if (value !== null && typeof value === "object") {
      const nested = numberUnder(value, keys, depth + 1);
      if (nested !== null && (best === null || nested > best)) best = nested;
    }
  }
  return best;
}

/**
 * Conversations decoded at once. A number the server states beats a count of
 * entries: while writing this, one serve answered /metrics with both
 * `batch_slots: 2` and a one-entry `slots` list, and the engine's log agreed
 * with the number, not the list. Only when nothing is stated does the shape of
 * the answer say it (a /slots array counts its entries). A context size or a
 * byte budget is not a slot count, so only the keys above are read.
 */
export function extractParallel(json: unknown, depth = 0): number | null {
  if (depth > 3 || json === null || typeof json !== "object") return null;
  const stated = numberUnder(json, PARALLEL_KEYS, depth);
  if (stated !== null) return stated;
  if (Array.isArray(json)) return json.length > 0 ? json.length : null;
  const slots = (json as Record<string, unknown>).slots;
  if (Array.isArray(slots) && slots.length > 0) return slots.length;
  return null;
}

/** Conversations whose cache the server parks between turns. */
export function extractParkedCaches(json: unknown): number | null {
  return numberUnder(json, PARKED_KEYS);
}

/** Loopback only: the timed probe spends real generations, so it stays local. */
export function isLocalProvider(providerUrl: string): boolean {
  try {
    const host = new URL(providerUrl).hostname;
    return host === "localhost" || host === "::1" || host === "127.0.0.1" || host.startsWith("127.");
  } catch {
    return false;
  }
}

/** One short completion, timed. `maxTokens` keeps decode work long enough to overlap. */
async function timedSingleRequest(
  providerUrl: string,
  model: string,
  timeoutMs: number,
  maxTokens = 1,
): Promise<number> {
  const base = providerUrl.replace(/\/+$/, "");
  const at = performance.now();
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: "Reply with the single character ok, then nothing else." }],
      max_tokens: maxTokens,
      temperature: 0,
      stream: false,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`provider answered HTTP ${res.status}`);
  await res.json().catch(() => null);
  return performance.now() - at;
}

/** How many slots a /slots array or a /metrics payload says are busy now. */
function processingCount(json: unknown): number | null {
  if (Array.isArray(json)) {
    return json.filter((slot) => slot !== null && typeof slot === "object" && (slot as Record<string, unknown>).is_processing === true).length;
  }
  if (json === null || typeof json !== "object") return null;
  const record = json as Record<string, unknown>;
  const live = record.live;
  if (live !== null && typeof live === "object") {
    const active = (live as Record<string, unknown>).active;
    if (typeof active === "number") return active;
  }
  if (Array.isArray(record.slots)) {
    return record.slots.filter((slot) => slot !== null && typeof slot === "object" && (slot as Record<string, unknown>).is_processing === true).length;
  }
  return null;
}

/** The busiest moment any capacity endpoint reported, or null if none answered. */
async function pollBusySlots(providerUrl: string): Promise<number | null> {
  let best: number | null = null;
  const base = providerUrl.replace(/\/+$/, "");
  let origin = base;
  try {
    origin = new URL(base).origin;
  } catch {
    // Leave origin as the base: a relative probe is still worth trying.
  }
  for (const url of new Set([`${origin}/slots`, `${origin}/metrics`, `${base}/metrics`])) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (!res.ok) continue;
      const count = processingCount(await res.json());
      if (count !== null && (best === null || count > best)) best = count;
    } catch {
      // Another endpoint may answer.
    }
  }
  return best;
}

/**
 * How many conversations the server runs at once, watched rather than
 * inferred. Fire `probes` short requests together while polling the server's
 * own per-slot state (/slots is_processing, /metrics live.active): the busiest
 * moment it admits to is the answer.
 *
 * Timing alone was tried first and is not trustworthy. A one-token request
 * measures prefill pipelining, not slot concurrency, and a warm baseline
 * against cold concurrent requests swings the result - the same live serve
 * measured as 3, then as 1, seconds apart. The wall clock is kept only as the
 * fallback for servers that publish no per-slot state.
 */
export async function measureProviderConcurrency(
  providerUrl: string,
  model: string,
  opts: { timeoutMs?: number; probes?: number } = {},
): Promise<number> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const probes = Math.max(2, opts.probes ?? 3);
  let peak = 0;
  let sawState = false;
  const watching = setInterval(() => {
    void pollBusySlots(providerUrl).then((count) => {
      if (count === null) return;
      sawState = true;
      if (count > peak) peak = count;
    });
  }, 100);
  try {
    // Warm the path twice and keep the second number: the first request on a
    // cold server is slower than itself, which would flatter the batch.
    await timedSingleRequest(providerUrl, model, timeoutMs);
    const single = await timedSingleRequest(providerUrl, model, timeoutMs);
    const started = performance.now();
    await Promise.all(
      Array.from({ length: probes }, () => timedSingleRequest(providerUrl, model, timeoutMs, 48)),
    );
    const wall = performance.now() - started;
    // What the server admits to, and what the wall clock proves, are two
    // different scans and either can be the truer one: an engine can fold
    // several conversations into the one slot it reports, and a server can
    // report two slots while pipelining prefill so that requests still queue.
    // A queue is recognised by wall time growing with the number of requests -
    // comparing against the slowest member proves nothing, because in a queue
    // the slowest member IS the wall.
    const overlapped = wall <= single * 1.6 ? probes : wall <= single * 2.2 ? 2 : 1;
    return Math.max(peak, overlapped);
  } catch {
    return sawState ? Math.max(1, peak) : 0;
  } finally {
    clearInterval(watching);
  }
}

/** The numbers a server declares on its capacity endpoints. */
export async function detectDeclaredCapability(
  providerUrl: string,
  timeoutMs = 4000,
): Promise<{ parallel: number; parked: number }> {
  let parallel = 0;
  let parked = 0;
  for (const url of batchProbeUrls(providerUrl)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) continue;
      const json = await res.json();
      const gotParallel = extractParallel(json) ?? 0;
      const gotParked = extractParkedCaches(json) ?? 0;
      if (gotParallel > parallel) parallel = gotParallel;
      if (gotParked > parked) parked = gotParked;
    } catch {
      // Try the next candidate URL.
    }
  }
  return { parallel, parked };
}

/**
 * The provider's capability: what it declares, and - on a loopback server that
 * declares no parallelism - what it measurably does. A remote API is left at
 * "unknown" rather than guessed at: its slots are not ours to evict, and
 * spending three generations to find out is the server's call, not cucode's.
 */
export async function detectBatchCapability(
  providerUrl: string,
  model: string,
  opts: { timeoutMs?: number; measure?: boolean } = {},
): Promise<BatchCapability> {
  const declared = await detectDeclaredCapability(providerUrl, opts.timeoutMs);
  // The count comes from what the server states; behaviour only confirms or
  // contradicts it. Two or more stated is the answer, and no probe is spent
  // second-guessing a number the engine volunteered about itself.
  if (declared.parallel > 1) {
    return { parallel: declared.parallel, parked: declared.parked, method: "declared" };
  }
  if (opts.measure === false || !isLocalProvider(providerUrl)) {
    return {
      parallel: declared.parallel,
      parked: declared.parked,
      method: declared.parallel > 0 ? "declared" : "unknown",
    };
  }
  // A stated single slot is still only a claim about one endpoint: it can
  // describe a narrower view than the engine behind it - this serve's /props
  // said 1 while its engine ran windows of 2 - so it is watched under load
  // before it is allowed to switch delegation off. Nothing outside the running
  // server decides this: not a launch file, not a model card, not an intent.
  const measured = await measureProviderConcurrency(providerUrl, model, { timeoutMs: opts.timeoutMs });
  // Watching proves that more than one conversation runs at once; it does not
  // count them. So an overturned "1" becomes 2: enough to open the door, not
  // enough to invent a number the server never stated.
  let parallel = declared.parallel;
  if (measured > parallel) parallel = parallel === 1 ? 2 : measured;
  if (parallel <= 0) return { parallel: 0, parked: declared.parked, method: "unknown" };
  return {
    parallel,
    parked: declared.parked,
    method: declared.parallel > 0 || declared.parked > 0 ? "declared+timed" : "timed",
  };
}

/**
 * What a delegation layer may do with this capability. One rule, because the
 * provider states one limit that matters: two or more conversations decoded at
 * once means a subagent can run beside this one; anything else means it cannot.
 *
 *   batch - subagents run beside the main thread, at most `workerBudget` at a time
 *   off   - the server decodes one conversation at a time, so a second request
 *           either waits for this one or displaces its cache: do not delegate
 *
 * Parked caches (`parked`) are still reported, but they no longer open the door
 * on their own. Measured here on a serve with one decode slot and four parked
 * caches: two conversations sent together came back at 26.6 s and 32.0 s while
 * one alone took 7.0 s - they shared the single slot, and the park only saved
 * the re-read the main thread would otherwise pay afterwards.
 */
export function delegationMode(cap: Pick<BatchCapability, "parallel" | "parked"> | null): DelegationMode {
  return cap && cap.parallel >= 2 ? "batch" : "off";
}

/**
 * The provider's limit, spent. One slot stays with this conversation; every
 * other slot the server can decode at once is a subagent. A delegation layer
 * sizes its pool by this and never hands out more workers than the server has
 * places to run them.
 */
export function workerBudget(cap: Pick<BatchCapability, "parallel" | "parked"> | null): number {
  if (!cap || delegationMode(cap) !== "batch") return 0;
  return Math.max(0, cap.parallel - 1);
}

/** Whether a second request may run beside the main one at this slot count. */
export function batchCapable(slots: number): boolean {
  return Number.isFinite(slots) && slots >= 2;
}
