import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import type { ChatMessage } from "./api";
import { normalizeCucodeMode, type AgentMode, type CucodeMode } from "./mode";
import type { Entry, SuggestionItem, SuggestionPopupState } from "./ui";

export type { Entry };

const SHELL_NOTICE_PREFIX = /^\[shell \d+ finished: /;
const MEMORY_TOOL_NAMES = new Set(["remember", "recall"]);
const MEMORY_CALL_PREFIX = /^(?:remember|recall)\s*\(/;

function isMemoryOpEntry(entry: Entry): boolean {
  if (entry.kind !== "tool") return false;
  if (entry.toolName !== undefined && MEMORY_TOOL_NAMES.has(entry.toolName)) return true;
  return MEMORY_CALL_PREFIX.test(entry.text.trimStart());
}

/**
 * Normalize entries read back from history. Background shell notices logged
 * before collapsed boxes stay plain `tool` prose and become collapsed boxes;
 * memory tool entries logged under the old always-hidden rule gain `memoryOp`
 * so config.showMemoryOps can reveal them instead of permanently hiding them.
 */
export function normalizeEntry(entry: Entry): Entry {
  if (entry.kind === "tool" && !entry.fileRead && SHELL_NOTICE_PREFIX.test(entry.text)) {
    entry.fileRead = true;
    entry.collapsed = true;
    entry.toolName = entry.toolName ?? "shell";
  }
  if (entry.hidden && isMemoryOpEntry(entry)) {
    entry.memoryOp = true;
    delete entry.hidden;
  }
  return entry;
}

export interface SessionMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export type TitleState = "default" | "heuristic" | "model" | "manual";

export interface SessionRecord extends SessionMeta {
  model: string;
  providerUrl: string;
  tokensUsed: number;
  /** Session throughput statistic: tokens generated, generation time in ms. */
  genTokensTotal?: number;
  inferMsTotal?: number;
  messages: ChatMessage[];
  entries: Entry[];
  /** Entries in the .entries log that predate the in-memory `entries` window. */
  pagedBase?: number;
  history: string[];
  queue: string[];
  /** Auto-naming state, persisted so resumed sessions keep titling. */
  titleState?: TitleState;
  /** Agent mode persisted with the session: plan (read-only) or build. */
  mode?: AgentMode;
  /** Top-level code/chat surface and its active persona. */
  cucodeMode?: CucodeMode;
  persona?: string | null;
  /**
   * The next-steps popup as it stood when the session was last saved: a box
   * that was still open at close reappears under the restored last response;
   * a dismissed one stays dismissed (the saved field is then null).
   */
  suggestions?: SuggestionPopupState | null;
  /**
   * True when the session was saved mid-stop: the last turn ended without the
   * model finishing (interrupted stream, dismissed ask, guardrail stop, empty
   * reply). Persisted so a restored session still offers empty-Enter resume
   * even though the flag normally lives only for the life of the process.
   */
  resumePending?: boolean;
}

const SESSION_DIR = join(process.env.CUCODE_HOME || homedir(), ".cucode", "sessions");

function ensureSessionDir(): void {
  mkdirSync(SESSION_DIR, { recursive: true });
}

export function sessionFilePath(id: string): string {
  return join(SESSION_DIR, `${id}.json`);
}

export function sessionLogPath(id: string): string {
  return join(SESSION_DIR, `${id}.log`);
}

/**
 * Append-only transcript log: one Entry per JSON line. This is the full
 * history; the in-memory window in the .json record may be trimmed, but
 * scrolling back always reads from here.
 */
export function sessionEntriesPath(id: string): string {
  return join(SESSION_DIR, `${id}.entries`);
}

export function appendSessionEntry(id: string, entry: Entry): void {
  ensureSessionDir();
  try {
    appendFileSync(sessionEntriesPath(id), JSON.stringify(entry) + "\n", {
      encoding: "utf8",
    });
  } catch {
    // A broken log must never take down the TUI; paging degrades to the
    // in-memory window instead.
  }
}

/** Append a whole batch of entries in one write (step flush at turn end). */
export function appendSessionEntries(id: string, entries: Entry[]): void {
  if (!entries.length) return;
  ensureSessionDir();
  try {
    const body = entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";
    appendFileSync(sessionEntriesPath(id), body, { encoding: "utf8" });
  } catch {
    // Same tolerance as the single-entry append.
  }
}

export function seedSessionEntries(id: string, entries: Entry[]): void {
  ensureSessionDir();
  const body = entries.map((entry) => JSON.stringify(entry)).join("\n");
  writeFileSync(sessionEntriesPath(id), body ? body + "\n" : "", { encoding: "utf8" });
}

export function clearSessionEntries(id: string): void {
  if (existsSync(sessionEntriesPath(id))) {
    writeFileSync(sessionEntriesPath(id), "", { encoding: "utf8" });
  }
}

export function readSessionEntries(id: string): Entry[] {
  const path = sessionEntriesPath(id);
  if (!existsSync(path)) return [];
  const out: Entry[] = [];
  for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const parsed = JSON.parse(line) as Entry;
      if (parsed && typeof parsed === "object" && typeof parsed.text === "string" &&
        typeof parsed.kind === "string") {
        out.push(normalizeEntry(parsed));
      }
    } catch {
      // Skip corrupt lines (e.g. a write interrupted mid-line).
    }
  }
  return out;
}

export function createSession(name?: string): SessionMeta {
  const now = new Date().toISOString();
  const id = randomUUID();
  const trimmed = name?.trim();
  return {
    id,
    name: trimmed || `session ${now}`,
    createdAt: now,
    updatedAt: now,
  };
}

/** True while a session still carries the generated timestamp name. */
export function isDefaultSessionName(name: string): boolean {
  return /^session \d{4}-\d{2}-\d{2}T/.test(name);
}

/**
 * Cut a short readable title out of a prompt: strip code fences and excess
 * whitespace, then trim to a word boundary. Used to auto-name sessions the
 * moment their first prompt arrives, before a model refines it.
 */
export function heuristicTitle(text: string, max = 48): string {
  const clean = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (clean.length <= max) return clean;
  const head = clean.slice(0, max);
  const space = head.lastIndexOf(" ");
  return (space > max / 2 ? head.slice(0, space) : head).trim();
}

/**
 * Render the tail of a conversation for the auto-title model call: the last
 * `maxExchanges` user/assistant exchanges, oldest first, each message folded
 * to one line and clipped, total size capped. The title is generated from
 * what the session is about right now, not just its opening prompt; when
 * the cap bites, the NEWEST exchanges are the ones kept.
 */
export function titleExcerpt(messages: ChatMessage[], maxExchanges = 20): string {
  const turns = messages.filter((m) => m.role === "user" || m.role === "assistant");
  // An exchange starts at a user message; keep the last `maxExchanges` ones.
  const starts: number[] = [];
  for (let i = 0; i < turns.length; i += 1) {
    if (turns[i].role === "user") starts.push(i);
  }
  const from = starts.length > maxExchanges ? starts[starts.length - maxExchanges] : 0;
  const parts: string[] = [];
  let budget = 4000;
  for (let i = turns.length - 1; i >= from && budget > 0; i -= 1) {
    const m = turns[i];
    const text = String(m.content ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, m.role === "user" ? 220 : 160);
    if (!text) continue;
    const line = `${m.role}: ${text}`;
    if (line.length + 1 > budget) break;
    parts.unshift(line);
    budget -= line.length + 1;
  }
  return parts.join("\n");
}

export function saveSession(record: SessionRecord): void {
  ensureSessionDir();
  writeFileSync(
    sessionFilePath(record.id),
    JSON.stringify(record, null, 2) + "\n",
    { encoding: "utf8" },
  );
}

/**
 * The last pre-compaction copy of a session. Compaction rewrites
 * `messages` in place and saves immediately, so a compaction that cut too
 * deep (or lost its summary) otherwise destroys the conversation for good:
 * the transcript log keeps the visible rows, but no wire history survives.
 * This side copy is what `/compact restore` reads back.
 */
export function sessionSnapshotPath(id: string): string {
  return join(SESSION_DIR, `${id}.precompact.json`);
}

export function saveSessionSnapshot(record: SessionRecord): void {
  ensureSessionDir();
  try {
    writeFileSync(
      sessionSnapshotPath(record.id),
      JSON.stringify(record, null, 2) + "\n",
      { encoding: "utf8" },
    );
  } catch {
    // A snapshot is a safety net: failing to write one must never stop the
    // compaction it protects against.
  }
}

export function readSessionSnapshot(id: string): SessionRecord | null {
  if (!id) return null;
  try {
    const parsed = JSON.parse(
      readFileSync(sessionSnapshotPath(id), "utf8"),
    ) as Partial<SessionRecord>;
    return parseSessionRecord(parsed);
  } catch {
    return null;
  }
}

export function readAllSessions(): SessionRecord[] {
  ensureSessionDir();

  const sessions: SessionRecord[] = [];
  for (const entry of readdirSync(SESSION_DIR)) {
    if (!entry.endsWith(".json")) continue;

    try {
      const parsed = JSON.parse(readFileSync(join(SESSION_DIR, entry), "utf8")) as Partial<SessionRecord>;
      const record = parseSessionRecord(parsed);
      if (record) sessions.push(record);
    } catch {
      // Ignore invalid session files.
    }
  }

  sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return sessions;
}

/**
 * Validate and normalize one parsed session file. Returns null for anything
 * that is not a record we would have written: the id/name/messages checks are
 * the historical gate, every other field falls back to its empty value.
 */
function parseSessionRecord(parsed: Partial<SessionRecord>): SessionRecord | null {
  if (typeof parsed.id !== "string" || typeof parsed.name !== "string") return null;
  if (!Array.isArray(parsed.messages)) return null;
  return {
    id: parsed.id,
    name: parsed.name,
    createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
    model: typeof parsed.model === "string" ? parsed.model : "",
    providerUrl: typeof parsed.providerUrl === "string" ? parsed.providerUrl : "",
    tokensUsed: typeof parsed.tokensUsed === "number" ? parsed.tokensUsed : 0,
    genTokensTotal: typeof parsed.genTokensTotal === "number" ? parsed.genTokensTotal : 0,
    inferMsTotal: typeof parsed.inferMsTotal === "number" ? parsed.inferMsTotal : 0,
    messages: parsed.messages,
    entries: Array.isArray(parsed.entries) ? parsed.entries : [],
    pagedBase: typeof parsed.pagedBase === "number" ? parsed.pagedBase : 0,
    history: Array.isArray(parsed.history) ? parsed.history : [],
    queue: Array.isArray(parsed.queue) ? parsed.queue : [],
    titleState: readTitleState(parsed.titleState),
    mode: parsed.mode === "plan" ? "plan" : "build",
    cucodeMode: normalizeCucodeMode(parsed.cucodeMode),
    persona: typeof parsed.persona === "string" ? parsed.persona : null,
    suggestions: readSuggestions(parsed.suggestions),
    resumePending: parsed.resumePending === true,
  };
}

/**
 * Read exactly one session by id, skipping the directory scan readAllSessions
 * does. Startup tab restore asks for known ids only; a missing, half-written,
 * or invalid file reads as null and the tab is skipped, same as before.
 */
export function readSessionById(id: string): SessionRecord | null {
  if (!id) return null;
  try {
    const parsed = JSON.parse(readFileSync(sessionFilePath(id), "utf8")) as Partial<SessionRecord>;
    return parseSessionRecord(parsed);
  } catch {
    return null;
  }
}

function readTitleState(raw: unknown): TitleState | undefined {
  return raw === "default" || raw === "heuristic" || raw === "model" || raw === "manual"
    ? raw
    : undefined;
}

/** Rebuild the popup from disk, dropping anything that is not the shape we wrote. */
function readSuggestions(raw: unknown): SuggestionPopupState | null | undefined {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object") return undefined;
  const popup = raw as Partial<SuggestionPopupState>;
  if (!Array.isArray(popup.items)) return undefined;
  const items = popup.items
    .filter(
      (item): item is SuggestionItem =>
        !!item && typeof item.title === "string" && item.title.trim() !== "",
    )
    .slice(0, 4)
    .map((item) => ({
      title: item.title.trim(),
      detail: typeof item.detail === "string" ? item.detail.trim() : "",
    }));
  // Fewer than two items never made a live popup, so it is not restored either.
  if (items.length < 2) return undefined;
  const index =
    typeof popup.index === "number" && popup.index >= 0 && popup.index < items.length
      ? Math.trunc(popup.index)
      : 0;
  return { items, index };
}

/**
 * Records belonging to one surface. A chat instance never lists the coding
 * agent's sessions and vice versa: they are different kinds of conversation,
 * and resuming a code session into a tool-free persona (or the other way round)
 * would silently change what the transcript means. Records written before the
 * split carry no mode and read as code.
 */
export function sessionsForMode(records: SessionRecord[], mode: CucodeMode): SessionRecord[] {
  return records.filter((record) => (record.cucodeMode ?? "code") === mode);
}

export function findSessions(query: string, sessions: SessionRecord[]): SessionRecord[] {
  const q = query.trim().toLowerCase();
  if (!q) return sessions;

  return sessions.filter((session) => {
    const id = session.id.toLowerCase();
    const name = session.name.toLowerCase();
    return id === q || name === q || id.startsWith(q) || name.startsWith(q);
  });
}

/**
 * The tabs left open in one folder: session ids in tab order plus the active
 * index. Sessions themselves stay global in the sessions dir; this file only
 * records which of them were open where, so starting cucode again in the same
 * folder rebuilds the same tab strip.
 */
export interface TabLayout {
  tabs: string[];
  active: number;
  updatedAt: string;
}

const TABS_FILE = join(process.env.CUCODE_HOME || homedir(), ".cucode", "tabs.json");

/**
 * A folder's key in tabs.json: resolved, case-folded on Windows, and split by
 * surface. Code and chat are different kinds of sessions, so each keeps its own
 * strip: the code key stays bare, which is what every layout written before the
 * split already uses.
 */
export function tabLayoutKey(cwd: string, mode: CucodeMode = "code"): string {
  const resolved = resolve(cwd);
  const folded = process.platform === "win32" ? resolved.toLowerCase() : resolved;
  return mode === "code" ? folded : `${folded}|${mode}`;
}

function readAllTabLayouts(): Record<string, TabLayout> {
  try {
    if (!existsSync(TABS_FILE)) return {};
    const parsed = JSON.parse(readFileSync(TABS_FILE, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, TabLayout> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const layout = value as Partial<TabLayout>;
      if (!layout || !Array.isArray(layout.tabs)) continue;
      out[key] = {
        tabs: layout.tabs.filter((id): id is string => typeof id === "string"),
        active: typeof layout.active === "number" ? layout.active : 0,
        updatedAt: typeof layout.updatedAt === "string" ? layout.updatedAt : "",
      };
    }
    return out;
  } catch {
    // A broken tabs.json must never block startup: treat it as "no layout".
    return {};
  }
}

/** The tab layout saved for one surface of a folder, or null when none was saved. */
export function readTabLayout(cwd: string, mode: CucodeMode = "code"): TabLayout | null {
  return readAllTabLayouts()[tabLayoutKey(cwd, mode)] ?? null;
}

/**
 * Replace (or, with an empty id list, remove) one surface's tab layout for a
 * folder. The map is re-read on every write so a second cucode instance working
 * in another folder, or the other surface of this one, never gets clobbered.
 */
export function writeTabLayout(cwd: string, mode: CucodeMode, tabs: string[], active: number): void {
  const key = tabLayoutKey(cwd, mode);
  const all = readAllTabLayouts();
  if (tabs.length === 0) delete all[key];
  else all[key] = { tabs, active, updatedAt: new Date().toISOString() };
  try {
    mkdirSync(join(process.env.CUCODE_HOME || homedir(), ".cucode"), { recursive: true });
    writeFileSync(TABS_FILE, JSON.stringify(all, null, 2) + "\n", { encoding: "utf8" });
  } catch {
    // Layout persistence is a convenience: a failed write only loses the tab
    // strip, never the conversations.
  }
}

export function appendSessionLog(id: string, event: string, data?: unknown): void {
  ensureSessionDir();
  const payload = data === undefined ? "" : ` ${JSON.stringify(data)}`;
  const line = `${new Date().toISOString()} ${event}${payload}\n`;
  // Append-only: appendFileSync creates the file and never re-reads it, so
  // each action event costs one write instead of a full read-modify-write.
  appendFileSync(sessionLogPath(id), line, { encoding: "utf8" });
}

export function sessionLogLines(id: string, limit = 40): string[] {
  const path = sessionLogPath(id);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(-limit);
}
