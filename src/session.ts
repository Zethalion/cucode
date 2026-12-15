import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ChatMessage } from "./api";
import type { Entry } from "./ui";

export type { Entry };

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
}

const SESSION_DIR = join(homedir(), ".cucode", "sessions");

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
        out.push(parsed);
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

export function readAllSessions(): SessionRecord[] {
  ensureSessionDir();

  const sessions: SessionRecord[] = [];
  for (const entry of readdirSync(SESSION_DIR)) {
    if (!entry.endsWith(".json")) continue;

    try {
      const parsed = JSON.parse(readFileSync(join(SESSION_DIR, entry), "utf8")) as Partial<SessionRecord>;
      if (typeof parsed.id !== "string" || typeof parsed.name !== "string") continue;
      if (!Array.isArray(parsed.messages)) continue;

      sessions.push({
        id: parsed.id,
        name: parsed.name,
        createdAt: typeof parsed.createdAt === "string" ? parsed.createdAt : "",
        updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
        model: typeof parsed.model === "string" ? parsed.model : "",
        providerUrl: typeof parsed.providerUrl === "string" ? parsed.providerUrl : "",
        tokensUsed: typeof parsed.tokensUsed === "number" ? parsed.tokensUsed : 0,
        genTokensTotal:
          typeof parsed.genTokensTotal === "number" ? parsed.genTokensTotal : 0,
        inferMsTotal: typeof parsed.inferMsTotal === "number" ? parsed.inferMsTotal : 0,
        messages: parsed.messages,
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
        pagedBase: typeof parsed.pagedBase === "number" ? parsed.pagedBase : 0,
        history: Array.isArray(parsed.history) ? parsed.history : [],
        queue: Array.isArray(parsed.queue) ? parsed.queue : [],
      });
    } catch {
      // Ignore invalid session files.
    }
  }

  sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return sessions;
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

export function appendSessionLog(id: string, event: string, data?: unknown): void {
  ensureSessionDir();
  const payload = data === undefined ? "" : ` ${JSON.stringify(data)}`;
  const path = sessionLogPath(id);
  const line = `${new Date().toISOString()} ${event}${payload}\n`;
  writeFileSync(path, existsSync(path) ? readFileSync(path, "utf8") + line : line, {
    encoding: "utf8",
  });
}

export function sessionLogLines(id: string, limit = 40): string[] {
  const path = sessionLogPath(id);
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(-limit);
}
