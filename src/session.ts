import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { ChatMessage } from "./api";
import type { Entry } from "./ui";

export interface SessionMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface SessionRecord extends SessionMeta {
  model: string;
  providerUrl: string;
  tokensUsed: number;
  messages: ChatMessage[];
  entries: Entry[];
  history: string[];
  queue: string[];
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
        messages: parsed.messages,
        entries: Array.isArray(parsed.entries) ? parsed.entries : [],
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
