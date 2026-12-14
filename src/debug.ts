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
  "memory",
  "session",
] as const;

export type DebugChannel = (typeof DEBUG_CHANNELS)[number];

const DEBUG_DIR = join(homedir(), ".cucode");
export const DEBUG_FILE = join(DEBUG_DIR, "debug.log");
export const ACTION_LOG_FILE = join(DEBUG_DIR, "actions.log");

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

/**
 * Always-on action log: prompts, attachments, tool calls, compaction, and queue
 * activity. Debug channels are optional; this file records actions regardless.
 */
export function actionCall(action: string, data?: unknown): void {
  mkdirSync(DEBUG_DIR, { recursive: true });
  const payload = data === undefined ? "" : ` ${JSON.stringify(data)}`;
  appendFileSync(
    ACTION_LOG_FILE,
    `${new Date().toISOString()} ${action}${payload}\n`,
    { encoding: "utf8" },
  );
}

export function actionLines(limit = 40): string[] {
  if (!existsSync(ACTION_LOG_FILE)) return [];
  const lines = readFileSync(ACTION_LOG_FILE, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim());
  return lines.slice(-limit);
}

export function clearActionLog(): void {
  mkdirSync(DEBUG_DIR, { recursive: true });
  writeFileSync(ACTION_LOG_FILE, "", { encoding: "utf8" });
}
