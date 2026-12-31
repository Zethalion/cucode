/**
 * Provider model detection.
 *
 * Model list and served-model probes remain core provider runtime contracts.
 * Context, thinking, and batch capability probes live in the provider-capability
 * plugin; api.ts and the turn loop remain core.
 */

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