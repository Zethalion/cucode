/**
 * Built-in provider capability plugin.
 *
 * Owns context, thinking, and batch capability probes. Model detection stays in
 * ../provider.ts; core telemetry consumes the contribution through the P0-06
 * provider seam and retains this module as its disabled-plugin fallback.
 */
import { extractModelName } from "../provider";
import type { PluginContext } from "../plugins";
import { detectBatchCapability } from "./capacity";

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
 * Thinking capabilities detected from a provider /props chat_template.
 * Named levels come from the template's `efforts` mapping, or - the Qwen 3.8
 * dialect - from `set reason_mods = [...]`, whose own default is named by
 * `set default_effort = '…'`; numeric budgets are accepted when the template
 * tests `reasoning_effort is number`.
 */
export interface ThinkingCapabilities {
  levels: string[];
  budgets: Record<string, number>;
  defaultBudget: number | null;
  /** The level the template falls back to when none is sent (mods dialect). */
  defaultLevel: string | null;
  supportsThinkingToggle: boolean;
  supportsNumericBudget: boolean;
  model: string | null;
}

/**
 * The Qwen 3.8 "reason mods" dialect: instead of an `efforts = {name: budget}`
 * mapping, the template validates the effort against a list
 * (`set reason_mods = ['low', …]`) and raises for anything else, so the list
 * IS the level set. `default_effort` names what the engine uses when the
 * request sends none. Persona mods (xomni, joker, …) ride along: they are
 * real efforts the template accepts, not decoration.
 */
function parseReasonMods(template: string): { levels: string[]; defaultLevel: string | null } {
  const list = template.match(/set\s+reason_mods\s*=\s*\[([^\]]*)\]/);
  const levels = list
    ? [...new Set([...list[1].matchAll(/['"]([A-Za-z0-9_-]+)['"]/g)].map((m) => m[1].toLowerCase()))]
    : [];
  // `default_effort` must not catch `default_effort_instruct`: the regex
  // anchors on the = that only follows the plain name.
  const def = template.match(/set\s+default_effort\s*=\s*['"]([A-Za-z0-9_-]+)['"]/);
  return { levels, defaultLevel: def ? def[1].toLowerCase() : null };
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
  const mods = parseReasonMods(template);
  // The `efforts` mapping wins when a template carries both: it is the
  // budget-bearing form, and its names are what that engine resolves.
  const levels = Object.keys(budgets).length ? Object.keys(budgets) : mods.levels;
  const supportsThinkingToggle = /\benable_thinking\b/.test(template);
  const supportsNumericBudget = /reasoning_effort\s+is\s+number/.test(template);
  if (!levels.length && !supportsThinkingToggle && !supportsNumericBudget) return null;
  return {
    levels,
    budgets,
    defaultBudget: parseDefaultBudget(template),
    defaultLevel: Object.keys(budgets).length ? null : mods.defaultLevel,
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


export const manifest = {
  id: "provider-capability",
  name: "Provider Capability",
  version: "1.0.0",
  description: "Provider context, thinking, and batch capability probes.",
  builtIn: true,
  defaultEnabled: true,
} as const;

export function activate(ctx: PluginContext): void {
  ctx.registerProvider({
    id: "provider-capability",
    detectCapabilities: (cfg) => detectBatchCapability(cfg.providerUrl, cfg.model.trim()),
  });
}
