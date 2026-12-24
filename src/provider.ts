/**
 * Provider capability detection.
 *
 * Local llama.cpp-style servers (the default provider here) publish their
 * runtime configuration on GET /props (and per-slot on GET /slots), which
 * includes the context window the model was actually loaded with. That is a
 * better source of truth for maxContext than a hand-typed number, so cucode
 * probes it at startup and whenever the provider URL changes.
 */

/** Candidate JSON keys that carry the context size, most specific first. */
const CTX_KEYS = [
  "total_n_ctx",
  "slot_n_ctx",
  "n_ctx",
  "context_size",
  "n_ctx_train",
] as const;

/**
 * Probe URLs for a provider base like "http://127.0.0.1:8080/v1": the
 * server-root /props and /slots (llama.cpp serves those next to /v1) plus
 * the /props variant some forks mount under the API path.
 */
export function contextProbeUrls(providerUrl: string): string[] {
  let url: URL;
  try {
    url = new URL(providerUrl);
  } catch {
    return [];
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return [];
  const origin = `${url.protocol}//${url.host}`;
  const base = providerUrl.replace(/\/+$/, "");
  return [...new Set([`${origin}/props`, `${base}/props`, `${origin}/slots`])];
}

/** Pull a positive integer context size out of a /props or /slots payload. */
export function extractContextSize(json: unknown): number | null {
  if (Array.isArray(json)) {
    const sizes = json
      .map(extractContextSize)
      .filter((n): n is number => n !== null);
    return sizes.length ? Math.max(...sizes) : null;
  }
  if (json && typeof json === "object") {
    const record = json as Record<string, unknown>;
    for (const key of CTX_KEYS) {
      const value = record[key];
      if (typeof value === "number" && Number.isInteger(value) && value > 0) {
        return value;
      }
    }
  }
  return null;
}

/**
 * Ask the provider for its real context size. Returns null when the server
 * does not answer (remote APIs without /props, offline, timeout): callers
 * then keep the configured value.
 */
export async function detectContextSize(
  providerUrl: string,
  timeoutMs = 4000,
): Promise<number | null> {
  for (const url of contextProbeUrls(providerUrl)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) continue;
      const size = extractContextSize(await res.json());
      if (size) return size;
    } catch {
      // Try the next candidate URL.
    }
  }
  return null;
}

/**
 * Probe URLs for the served model name: the OpenAI-standard model list
 * first (its ids are exactly what the chat endpoint accepts), then the
 * llama.cpp /props endpoints that name the loaded model.
 */
export function modelProbeUrls(providerUrl: string): string[] {
  let url: URL;
  try {
    url = new URL(providerUrl);
  } catch {
    return [];
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return [];
  const origin = `${url.protocol}//${url.host}`;
  const base = providerUrl.replace(/\/+$/, "");
  return [...new Set([`${base}/models`, `${origin}/props`, `${base}/props`])];
}

/** One model entry from a list payload: {id}, {name}, or a bare string. */
function modelIdOf(item: unknown): string | null {
  if (typeof item === "string" && item.trim()) return item.trim();
  if (item && typeof item === "object") {
    const record = item as Record<string, unknown>;
    for (const key of ["id", "name", "model"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

/**
 * Pull the served model's id out of a probe payload: an OpenAI model list
 * ({data:[{id}]}, {models:[...]}, a bare array, or bare strings) or a
 * llama.cpp /props object (model_alias, then model_path).
 */
export function extractModelName(json: unknown): string | null {
  if (Array.isArray(json)) {
    for (const item of json) {
      const id = modelIdOf(item);
      if (id) return id;
    }
    return null;
  }
  if (json && typeof json === "object") {
    const record = json as Record<string, unknown>;
    for (const key of ["data", "models"]) {
      const list = record[key];
      if (Array.isArray(list)) {
        for (const item of list) {
          const id = modelIdOf(item);
          if (id) return id;
        }
      }
    }
    for (const key of ["model_alias", "model_path", "model"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

/**
 * Ask the provider which model it actually serves. Null when nothing
 * answers with a name (offline, or a server exposing neither /models nor
 * /props).
 */
export async function detectProviderModel(
  providerUrl: string,
  timeoutMs = 4000,
): Promise<string | null> {
  for (const url of modelProbeUrls(providerUrl)) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) continue;
      const name = extractModelName(await res.json());
      if (name) return name;
    } catch {
      // Try the next candidate URL.
    }
  }
  return null;
}

/**
 * Thinking capabilities detected from a provider /props chat_template.
 * Named levels come from the template's `efforts` mapping; numeric budgets
 * are accepted when the template tests `reasoning_effort is number`.
 */
export interface ThinkingCapabilities {
  levels: string[];
  budgets: Record<string, number>;
  defaultBudget: number | null;
  supportsThinkingToggle: boolean;
  supportsNumericBudget: boolean;
  model: string | null;
}

function parseEffortsMapping(template: string): Record<string, number> {
  const budgets: Record<string, number> = {};
  const match = template.match(/efforts\s*=\s*\{([^}]*)\}/);
  if (!match) return budgets;
  const body = match[1];
  const pair = /['"]?([A-Za-z0-9_-]+)['"]?\s*:\s*(\d+)/g;
  for (const m of body.matchAll(pair)) {
    const name = m[1].toLowerCase();
    const budget = Number(m[2]);
    if (Number.isFinite(budget) && budget > 0) budgets[name] = budget;
  }
  return budgets;
}

function parseDefaultBudget(template: string): number | null {
  const matches = [...template.matchAll(/set\s+budget\s*=\s*(\d+)/g)];
  if (!matches.length) return null;
  const budget = Number(matches[matches.length - 1][1]);
  return Number.isFinite(budget) && budget > 0 ? budget : null;
}

/**
 * Pull thinking capabilities out of a /props payload. Null when the server
 * exposes no chat_template or no thinking controls at all.
 */
export function extractThinkingCapabilities(json: unknown): ThinkingCapabilities | null {
  if (!json || typeof json !== "object") return null;
  const record = json as Record<string, unknown>;
  const template = typeof record.chat_template === "string" ? record.chat_template : "";
  if (!template) return null;
  const budgets = parseEffortsMapping(template);
  const levels = Object.keys(budgets);
  const supportsThinkingToggle = /\benable_thinking\b/.test(template);
  const supportsNumericBudget = /reasoning_effort\s+is\s+number/.test(template);
  if (!levels.length && !supportsThinkingToggle && !supportsNumericBudget) return null;
  return {
    levels,
    budgets,
    defaultBudget: parseDefaultBudget(template),
    supportsThinkingToggle,
    supportsNumericBudget,
    model: extractModelName(json),
  };
}

/**
 * Ask the provider for thinking capabilities exposed in /props. Null when
 * no server answers with a chat_template carrying thinking controls.
 */
export async function detectThinkingCapabilities(
  providerUrl: string,
  timeoutMs = 4000,
): Promise<ThinkingCapabilities | null> {
  for (const url of contextProbeUrls(providerUrl)) {
    if (!url.endsWith("/props")) continue;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) continue;
      const caps = extractThinkingCapabilities(await res.json());
      if (caps) return caps;
    } catch {
      // Try the next candidate URL.
    }
  }
  return null;
}

/**
 * Every model id the provider lists (for /models). Null when the model
 * list endpoint is unreachable; an empty array means it answered with
 * nothing listed.
 */
export async function listProviderModels(
  providerUrl: string,
  timeoutMs = 4000,
): Promise<string[] | null> {
  for (const url of modelProbeUrls(providerUrl)) {
    if (!url.endsWith("/models")) continue;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!res.ok) continue;
      const json = await res.json();
      const list = Array.isArray(json)
        ? json
        : json && typeof json === "object"
          ? ((json as Record<string, unknown>).data ??
            (json as Record<string, unknown>).models ??
            [])
          : [];
      const ids = (Array.isArray(list) ? list : [])
        .map(modelIdOf)
        .filter((id): id is string => id !== null);
      return ids;
    } catch {
      // Try the next candidate URL.
    }
  }
  return null;
}
// ------------------------------------------------------------------ batch capability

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

/** Keys that name how many conversations run at once, most specific first. */
const PARALLEL_KEYS = ["slot_count", "n_parallel", "max_slots", "parallel", "slots_total"] as const;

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
export type DelegationMode = "batch" | "handoff" | "off";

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
 * Conversations decoded at once: a /slots array counts its entries, a /props or
 * /metrics object states the number. A context size or a byte budget is not a
 * slot count, so only the keys above are read.
 */
export function extractParallel(json: unknown, depth = 0): number | null {
  if (depth > 3 || json === null || typeof json !== "object") return null;
  if (Array.isArray(json)) return json.length > 0 ? json.length : null;
  const slots = (json as Record<string, unknown>).slots;
  if (Array.isArray(slots) && slots.length > 0) return slots.length;
  return numberUnder(json, PARALLEL_KEYS, depth);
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

/** One one-token completion, timed. Throws when the server refuses or stalls. */
async function timedSingleRequest(providerUrl: string, model: string, timeoutMs: number): Promise<number> {
  const base = providerUrl.replace(/\/+$/, "");
  const at = performance.now();
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: "Reply with the single character ok." }],
      max_tokens: 1,
      temperature: 0,
      stream: false,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`provider answered HTTP ${res.status}`);
  await res.json().catch(() => null);
  return performance.now() - at;
}

/**
 * Measure how many requests the server really serves at once: one alone, then
 * `probes` together. Overlap shows as a wall time about equal to the slowest
 * member; a queue shows as roughly probes times the single request.
 */
export async function measureProviderConcurrency(
  providerUrl: string,
  model: string,
  opts: { timeoutMs?: number; probes?: number } = {},
): Promise<number> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const probes = Math.max(2, opts.probes ?? 3);
  try {
    const single = await timedSingleRequest(providerUrl, model, timeoutMs);
    const started = performance.now();
    const each = await Promise.all(
      Array.from({ length: probes }, () => timedSingleRequest(providerUrl, model, timeoutMs)),
    );
    const wall = performance.now() - started;
    const slowest = Math.max(...each);
    if (wall <= slowest * 1.35 && wall <= single * 1.4) return probes;
    if (wall <= single * 2.2) return 2;
    return 1;
  } catch {
    return 0;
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
  if (declared.parallel > 0) {
    return { parallel: declared.parallel, parked: declared.parked, method: "declared" };
  }
  if (opts.measure === false || !isLocalProvider(providerUrl)) {
    return { parallel: declared.parallel, parked: declared.parked, method: "unknown" };
  }
  const measured = await measureProviderConcurrency(providerUrl, model, { timeoutMs: opts.timeoutMs });
  if (measured <= 0) return { parallel: 0, parked: declared.parked, method: "unknown" };
  return {
    parallel: measured,
    parked: declared.parked,
    method: declared.parked > 0 ? "declared+timed" : "timed",
  };
}

/**
 * What a delegation layer may do with this capability:
 *   batch   - run a subagent beside the main thread (two or more decode slots)
 *   handoff - run subagents one at a time while the server parks the main
 *             conversation's cache, so nothing has to be re-read
 *   off     - one slot and nothing parked: a second request costs the main
 *             thread its whole prompt, so do not delegate
 */
export function delegationMode(cap: Pick<BatchCapability, "parallel" | "parked"> | null): DelegationMode {
  if (!cap) return "off";
  if (cap.parallel >= 2) return "batch";
  if (cap.parallel === 1 && cap.parked >= 2) return "handoff";
  return "off";
}

/** Whether a second request may run beside the main one at this slot count. */
export function batchCapable(slots: number): boolean {
  return Number.isFinite(slots) && slots >= 2;
}
