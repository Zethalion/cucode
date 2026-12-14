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
