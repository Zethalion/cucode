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

// The settings home is one knob: CUCODE_HOME moves config, sessions, tabs,
// logs, memory and the PID registry together, so an isolated instance (or a
// smoke test) really is isolated instead of appending to the developer's own
// 11 MB actions.log.
const DEBUG_DIR = join(process.env.CUCODE_HOME || homedir(), ".cucode");
export const DEBUG_FILE = join(DEBUG_DIR, "debug.log");
export const ACTION_LOG_FILE = join(DEBUG_DIR, "actions.log");

// Buffered log writes: debugCall and actionCall fire on every API round, tool
// call, queue event, and click. Opening the file per event made the hot paths
// pay a syscall storm, so lines queue in memory and land in one grouped
// append per ~100ms. Every read path (debugLines, actionLines, the clear
// commands) flushes first, and cleanup() drains the queue on exit, so no
// reader ever sees fewer lines than the synchronous version wrote.
interface QueuedLogLine {
  file: string;
  line: string;
}
const logQueue: QueuedLogLine[] = [];
let logFlushTimer: ReturnType<typeof setTimeout> | null = null;

function queueLogLine(file: string, line: string): void {
  logQueue.push({ file, line });
  if (logFlushTimer) return;
  logFlushTimer = setTimeout(() => {
    logFlushTimer = null;
    flushDebugLogs();
  }, 100);
  logFlushTimer.unref?.();
}

/** Write every queued log line now, grouped per file. Idempotent when empty. */
export function flushDebugLogs(): void {
  if (logFlushTimer) {
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
  }
  if (!logQueue.length) return;
  const batch = logQueue.splice(0, logQueue.length);
  const byFile = new Map<string, string>();
  for (const item of batch) byFile.set(item.file, (byFile.get(item.file) ?? "") + item.line);
  try {
    mkdirSync(DEBUG_DIR, { recursive: true });
    for (const [file, body] of byFile) appendFileSync(file, body, { encoding: "utf8" });
  } catch {
    // A broken log must never take down the TUI; the batch is dropped.
  }
}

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

  const payload = data === undefined ? "" : ` ${JSON.stringify(data)}`;
  queueLogLine(DEBUG_FILE, `${new Date().toISOString()} ${channel} ${event}${payload}\n`);
}

export function debugLines(limit = 40): string[] {
  flushDebugLogs();
  if (!existsSync(DEBUG_FILE)) return [];
  const lines = readFileSync(DEBUG_FILE, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim());
  return lines.slice(-limit);
}

export function clearDebugLog(): void {
  flushDebugLogs();
  mkdirSync(DEBUG_DIR, { recursive: true });
  writeFileSync(DEBUG_FILE, "", { encoding: "utf8" });
}

/**
 * Always-on action log: prompts, attachments, tool calls, compaction, and queue
 * activity. Debug channels are optional; this file records actions regardless.
 */
export function actionCall(action: string, data?: unknown): void {
  const payload = data === undefined ? "" : ` ${JSON.stringify(data)}`;
  queueLogLine(ACTION_LOG_FILE, `${new Date().toISOString()} ${action}${payload}\n`);
}

export function actionLines(limit = 40): string[] {
  flushDebugLogs();
  if (!existsSync(ACTION_LOG_FILE)) return [];
  const lines = readFileSync(ACTION_LOG_FILE, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim());
  return lines.slice(-limit);
}

export function clearActionLog(): void {
  flushDebugLogs();
  mkdirSync(DEBUG_DIR, { recursive: true });
  writeFileSync(ACTION_LOG_FILE, "", { encoding: "utf8" });
}
