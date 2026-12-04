import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Config } from "./config";

export const DEBUG_CHANNELS = [
  "api",
  "stream",
  "tool",
  "compaction",
  "queue",
  "turn",
  "config",
] as const;

export type DebugChannel = (typeof DEBUG_CHANNELS)[number];

const DEBUG_DIR = join(homedir(), ".cucode");
export const DEBUG_FILE = join(DEBUG_DIR, "debug.log");

/**
 * Write a debugging event to the configured channel log.
 * No-op when debugging is disabled or the channel is not selected.
 */
export function debugCall(
  config: Config,
  channel: DebugChannel,
  event: string,
  data?: unknown,
): void {
  if (!config.debugEnabled) return;
  if (!config.debugChannels.includes(channel)) return;

  mkdirSync(DEBUG_DIR, { recursive: true });
  const payload = data === undefined ? "" : ` ${JSON.stringify(data)}`;
  appendFileSync(
    DEBUG_FILE,
    `${new Date().toISOString()} ${channel} ${event}${payload}\n`,
    { encoding: "utf8" },
  );
}

export function debugLines(limit = 40): string[] {
  if (!existsSync(DEBUG_FILE)) return [];
  const lines = readFileSync(DEBUG_FILE, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim());
  return lines.slice(-limit);
}

export function clearDebugLog(): void {
  mkdirSync(DEBUG_DIR, { recursive: true });
  writeFileSync(DEBUG_FILE, "", { encoding: "utf8" });
}
