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
