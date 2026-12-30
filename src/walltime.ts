// Global wall-time statistics for completed provider responses. The store is
// deliberately separate from session samples: every tab and workspace reads
// and writes the same machine-wide file, keyed by normalized provider URL and
// model id.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface WallTimeEntry {
  providerUrl: string;
  model: string;
  count: number;
  totalMs: number;
  lastMs: number;
  lastAt: number;
}

export interface WallTimeSummary {
  count: number;
  totalMs: number;
  averageMs: number | null;
  latest: WallTimeEntry | null;
}

export interface WallTimeSample {
  providerUrl: string;
  model: string;
  wallMs: number;
  at?: number;
}

/** The machine-wide store, moved with CUCODE_HOME like config and logs. */
export function wallTimeFile(): string {
  return join(process.env.CUCODE_HOME || homedir(), ".cucode", "walltime.json");
}

function normalizeProviderUrl(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

function entryKey(providerUrl: string, model: string): string {
  return JSON.stringify([normalizeProviderUrl(providerUrl), model.trim()]);
}

function nonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function normalizeEntry(value: unknown): WallTimeEntry | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.providerUrl !== "string" || typeof record.model !== "string") return null;
  const count = nonNegative(record.count);
  const totalMs = nonNegative(record.totalMs);
  const lastMs = nonNegative(record.lastMs);
  const lastAt = nonNegative(record.lastAt);
  if (count === null || totalMs === null || lastMs === null || lastAt === null || count < 1) {
    return null;
  }
  return {
    providerUrl: normalizeProviderUrl(record.providerUrl),
    model: record.model.trim(),
    count: Math.floor(count),
    totalMs,
    lastMs,
    lastAt,
  };
}

/** Read the global store. A missing or malformed file is an empty store. */
export function readWallTimeStats(file: string = wallTimeFile()): WallTimeEntry[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    const rawEntries = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object"
        ? (parsed as { entries?: unknown }).entries
        : undefined;
    if (!Array.isArray(rawEntries)) return [];
    const byKey = new Map<string, WallTimeEntry>();
    for (const raw of rawEntries) {
      const entry = normalizeEntry(raw);
      if (!entry) continue;
      const key = entryKey(entry.providerUrl, entry.model);
      const previous = byKey.get(key);
      if (!previous) {
        byKey.set(key, entry);
        continue;
      }
      previous.count += entry.count;
      previous.totalMs += entry.totalMs;
      if (entry.lastAt >= previous.lastAt) {
        previous.lastMs = entry.lastMs;
        previous.lastAt = entry.lastAt;
      }
    }
    return [...byKey.values()];
  } catch {
    return [];
  }
}

/** Find one provider/model aggregate, normalizing URL and model spelling. */
export function wallTimeEntryFor(
  entries: readonly WallTimeEntry[],
  providerUrl: string,
  model: string,
): WallTimeEntry | null {
  const key = entryKey(providerUrl, model);
  return entries.find((entry) => entryKey(entry.providerUrl, entry.model) === key) ?? null;
}

/** Aggregate all provider/model pairs, including the most recent response. */
export function summarizeWallTime(entries: readonly WallTimeEntry[]): WallTimeSummary {
  let count = 0;
  let totalMs = 0;
  let latest: WallTimeEntry | null = null;
  for (const entry of entries) {
    count += entry.count;
    totalMs += entry.totalMs;
    if (!latest || entry.lastAt >= latest.lastAt) latest = entry;
  }
  return {
    count,
    totalMs,
    averageMs: count > 0 ? totalMs / count : null,
    latest,
  };
}

/**
 * Record one completed, non-aborted provider response. The read-modify-write
 * is synchronous so tabs in one process cannot interleave a partial update.
 * A broken store never prevents the turn from completing.
 */
export function recordWallTime(
  sample: WallTimeSample,
  file: string = wallTimeFile(),
): WallTimeEntry | null {
  if (!Number.isFinite(sample.wallMs) || sample.wallMs < 0) return null;
  const providerUrl = normalizeProviderUrl(sample.providerUrl);
  const model = sample.model.trim();
  if (!providerUrl || !model) return null;
  const at = Number.isFinite(sample.at) ? sample.at! : Date.now();
  const entries = readWallTimeStats(file);
  const key = entryKey(providerUrl, model);
  let entry = entries.find((candidate) => entryKey(candidate.providerUrl, candidate.model) === key);
  if (!entry) {
    entry = { providerUrl, model, count: 0, totalMs: 0, lastMs: 0, lastAt: 0 };
    entries.push(entry);
  }
  entry.count += 1;
  entry.totalMs += sample.wallMs;
  entry.lastMs = sample.wallMs;
  entry.lastAt = at;
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ version: 1, entries }, null, 2) + "\n", { encoding: "utf8" });
  } catch {
    // Statistics are best-effort; a read-only home must not break the TUI.
  }
  return entry;
}
