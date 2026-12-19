// memory.ts — cross-session memory. bun:sqlite is the source of truth; MEMORY.md is a
// GENERATED snapshot (do not hand-edit it — every mutation rewrites the file from the DB).
//
//   bun src/memory.ts                        # list everything
//   bun src/memory.ts list [kind]            # note|preference|decision|fact|reference|all
//   bun src/memory.ts show <id>
//   bun src/memory.ts add "<text>" [--kind=] [--title=] [--tags=a,b] [--source=] [--pin]
//   bun src/memory.ts note <id> "<text>"     # append a line to an existing memory
//   bun src/memory.ts set <id> field=value ...
//   bun src/memory.ts pin <id> | unpin <id>
//   bun src/memory.ts del <id>
//   bun src/memory.ts search <text>          # across ALL kinds
//   bun src/memory.ts stats | path | sync
//
// Inside the TUI the same surface is `/memory ...` (see src/main.ts).
//
// Why a DB and not just a file: memory is written from many sessions, sometimes while
// another session is running. A single generated Markdown file is convenient to read but
// cannot be merged; the DB is the merge point, the file is a human-readable mirror.
//
// Why injection into the system prompt: a memory nobody reads is not memory. Every turn
// starts with the pinned-first block built by renderMemoryBlock(), bounded by
// config.memoryMaxChars so the store can never eat the context window.
//
// Paths are overridable through the environment so a test can drive the store against a
// throwaway DB/file instead of the real ~/.cucode memory.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Database } from "bun:sqlite";

export const MEMORY_KINDS = ["note", "preference", "decision", "fact", "reference"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export interface MemoryRow {
  id: number;
  kind: string;
  title: string;
  content: string;
  tags: string;
  source: string;
  pinned: number;
  created: string;
  updated: string;
}

export interface MemoryInput {
  content: string;
  kind?: string;
  title?: string;
  tags?: string;
  source?: string;
  pin?: boolean;
}

const MEMORY_DIR =
  process.env.CUCODE_MEMORY_DIR || join(process.env.CUCODE_HOME || homedir(), ".cucode");

export const MEMORY_DB_PATH = process.env.CUCODE_MEMORY_DB || join(MEMORY_DIR, "memory.db");
export const MEMORY_MD_PATH = process.env.CUCODE_MEMORY_MD || join(MEMORY_DIR, "MEMORY.md");

const SCHEMA = `
create table if not exists memories(
  id integer primary key autoincrement,
  kind text not null default 'note',
  title text not null default '',
  content text not null,
  tags text not null default '',
  source text not null default '',
  pinned integer not null default 0,
  created text not null,
  updated text not null);
create index if not exists memories_kind on memories(kind);
create table if not exists memory_events(
  n integer primary key autoincrement,
  mid integer not null,
  at text not null,
  what text not null);
`;

let db: Database | null = null;

// Provenance for memories written without an explicit source: the TUI sets this to the
// current session name at startup and on every session switch, so entries written by the
// remember tool can be traced back to the session that produced them.
let currentSource = "session";

export function setMemorySource(source: string): void {
  currentSource = source.trim() || "session";
}

export function memorySource(): string {
  return currentSource;
}

function getDb(): Database {
  if (db) return db;
  mkdirSync(dirname(MEMORY_DB_PATH), { recursive: true });
  const handle = new Database(MEMORY_DB_PATH, { create: true });
  handle.run("pragma journal_mode = wal");
  handle.run(SCHEMA);
  db = handle;
  return handle;
}

function now(): string {
  return new Date().toISOString().slice(0, 16).replace("T", " ");
}

function die(message: string): never {
  console.error(`memory: ${message}`);
  process.exit(1);
}

function guardKind(kind: string): string {
  const value = (kind || "note").trim().toLowerCase();
  if (!(MEMORY_KINDS as readonly string[]).includes(value)) {
    throw new Error(`bad kind "${kind}". use: ${MEMORY_KINDS.join("|")}`);
  }
  return value;
}

function logEvent(mid: number, what: string): void {
  getDb().run("insert into memory_events(mid,at,what) values(?,?,?)", [mid, now(), what]);
}

function row(id: number): MemoryRow | null {
  return (getDb().query("select * from memories where id=?").get(id) as MemoryRow | null) ?? null;
}

function mustRow(id: number): MemoryRow {
  const found = row(id);
  if (!found) throw new Error(`no memory #${id}`);
  return found;
}

// ---------------------------------------------------------------- mutations

export function addMemory(input: MemoryInput): MemoryRow {
  const content = (input.content ?? "").trim();
  if (!content) throw new Error("memory content is empty");
  const kind = guardKind(input.kind ?? "note");
  const stamp = now();
  // Same text twice is one memory: merge into the existing row (bump
  // updated, honour a late pin) instead of stacking duplicates that each
  // eat a slice of the injection budget.
  const norm = content.replace(/\s+/g, " ").toLowerCase();
  const twin = listMemories().find((r) => r.content.replace(/\s+/g, " ").toLowerCase() === norm);
  if (twin) {
    getDb().run("update memories set updated=?, pinned=max(pinned, ?) where id=?", [
      stamp,
      input.pin ? 1 : 0,
      twin.id,
    ]);
    logEvent(twin.id, "add merged duplicate");
    syncMemoryMd();
    return mustRow(twin.id);
  }
  const statement = getDb().run(
    "insert into memories(kind,title,content,tags,source,pinned,created,updated) values(?,?,?,?,?,?,?,?)",
    [
      kind,
      (input.title ?? "").trim(),
      content,
      normalizeTags(input.tags ?? ""),
      (input.source ?? "").trim() || currentSource,
      input.pin ? 1 : 0,
      stamp,
      stamp,
    ],
  );
  const created = mustRow(Number(statement.lastInsertRowid));
  logEvent(created.id, `add kind=${kind}${created.pinned ? " pinned" : ""}`);
  syncMemoryMd();
  return created;
}

export function updateMemory(
  id: number,
  patch: Partial<Pick<MemoryRow, "kind" | "title" | "content" | "tags" | "source" | "pinned">>,
  auditLabel?: string,
): MemoryRow {
  const before = mustRow(id);
  const sets: string[] = [];
  const values: unknown[] = [];

  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (field === "kind") {
      sets.push("kind=?");
      values.push(guardKind(String(value)));
    } else if (field === "tags") {
      sets.push("tags=?");
      values.push(normalizeTags(String(value)));
    } else if (field === "pinned") {
      sets.push("pinned=?");
      values.push(value ? 1 : 0);
    } else if (field === "content") {
      const content = String(value).trim();
      if (!content) throw new Error("memory content is empty");
      sets.push("content=?");
      values.push(content);
    } else {
      sets.push(`${field}=?`);
      values.push(String(value).trim());
    }
  }

  if (!sets.length) return before;
  sets.push("updated=?");
  values.push(now(), id);
  getDb().run(`update memories set ${sets.join(",")} where id=?`, values as never);
  logEvent(id, auditLabel ? `${auditLabel} ${Object.keys(patch).join(",")}` : `set ${Object.keys(patch).join(",")}`);
  syncMemoryMd();
  return mustRow(id);
}

export function noteMemory(id: number, text: string): MemoryRow {
  const addition = (text ?? "").trim();
  if (!addition) throw new Error("note text is empty");
  const before = mustRow(id);
  const content = before.content ? `${before.content}\n${addition}` : addition;
  return updateMemory(id, { content }, "note");
}

export function setPinned(id: number, pinned: boolean): MemoryRow {
  const before = mustRow(id);
  if (before.pinned === (pinned ? 1 : 0)) return before;
  getDb().run("update memories set pinned=?, updated=? where id=?", [pinned ? 1 : 0, now(), id]);
  logEvent(id, pinned ? "pin" : "unpin");
  syncMemoryMd();
  return mustRow(id);
}

export function deleteMemory(id: number): boolean {
  const before = row(id);
  if (!before) return false;
  getDb().run("delete from memories where id=?", [id]);
  getDb().run("delete from memory_events where mid=?", [id]);
  logEvent(id, `del "${before.content.slice(0, 60)}"`);
  syncMemoryMd();
  return true;
}

// ---------------------------------------------------------------- queries

export function listMemories(kind?: string): MemoryRow[] {
  const filter = kind && kind !== "all" ? guardKind(kind) : "";
  const sql = filter
    ? "select * from memories where kind=? order by pinned desc, updated desc, id desc"
    : "select * from memories order by pinned desc, updated desc, id desc";
  const statement = getDb().query(sql);
  return (filter ? statement.all(filter) : statement.all()) as MemoryRow[];
}

export function searchMemories(query: string, kind?: string): MemoryRow[] {
  const q = (query ?? "").trim().toLowerCase();
  if (!q) return listMemories(kind);
  const like = `%${q.replace(/[%_]/g, "")}%`;
  const filter = kind && kind !== "all" ? guardKind(kind) : "";
  const base =
    "select * from memories where lower(title||' '||content||' '||tags||' '||kind) like ?";
  const sql = filter
    ? `${base} and kind=? order by pinned desc, updated desc, id desc`
    : `${base} order by pinned desc, updated desc, id desc`;
  const statement = getDb().query(sql);
  return (filter ? statement.all(like, filter) : statement.all(like)) as MemoryRow[];
}

export function getMemory(id: number): MemoryRow | null {
  return row(id);
}

export function memoryEvents(id: number): { at: string; what: string }[] {
  return getDb()
    .query("select at, what from memory_events where mid=? order by n")
    .all(id) as { at: string; what: string }[];
}

export function countMemories(): number {
  const record = getDb().query("select count(*) n from memories").get() as { n: number };
  return Number(record.n);
}

export function memoryStats(): { total: number; pinned: number; byKind: Record<string, number>; updated: string } {
  const handle = getDb();
  const byKind: Record<string, number> = {};
  for (const r of handle.query("select kind, count(*) n from memories group by kind").all() as {
    kind: string;
    n: number;
  }[]) {
    byKind[r.kind] = Number(r.n);
  }
  const pinned = Number(
    (handle.query("select count(*) n from memories where pinned=1").get() as { n: number }).n,
  );
  const updated = String(
    (handle.query("select max(updated) u from memories").get() as { u: string | null }).u ?? "",
  );
  return { total: countMemories(), pinned, byKind, updated };
}

// ---------------------------------------------------------------- snapshot + injection

function normalizeTags(tags: string): string {
  return tags
    .split(",")
    .map((tag) => tag.trim().replace(/^#/, "").toLowerCase())
    .filter((tag) => tag.length > 0)
    .join(",");
}

/**
 * Regenerate MEMORY.md from the database. The file is a mirror, never the source:
 * hand edits are lost on the next mutation, exactly like ISSUES.md in the issue tracker.
 */
export function syncMemoryMd(): void {
  mkdirSync(dirname(MEMORY_MD_PATH), { recursive: true });
  const rows = listMemories();
  const lines = [
    "# cucode memory",
    "",
    "<!-- GENERATED from the sqlite store — do not hand-edit; edits are lost on the next change. -->",
    `<!-- source: ${MEMORY_DB_PATH} -->`,
    `<!-- updated: ${now()}  entries: ${rows.length} -->`,
    "",
    "Persistent facts cucode carries between sessions. Pinned entries come first and are",
    "always injected into the system prompt; the rest follow, newest first.",
    "",
  ];

  if (!rows.length) {
    lines.push("(no memories yet — add one with `/memory add \"...\"` or `bun src/memory.ts add \"...\")`");
  }

  for (const r of rows) {
    lines.push(`## #${r.id} [${r.kind}]${r.pinned ? " [pinned]" : ""}${r.title ? ` ${r.title}` : ""}`);
    lines.push("");
    for (const line of r.content.split(/\r?\n/)) lines.push(`> ${line}`);
    lines.push("");
    const meta: string[] = [`created ${r.created}`, `updated ${r.updated}`];
    if (r.tags) meta.push(`tags ${r.tags}`);
    if (r.source) meta.push(`source ${r.source}`);
    lines.push(`<!-- ${meta.join("  ")} -->`);
    lines.push("");
  }

  writeFileSync(MEMORY_MD_PATH, `${lines.join("\n")}\n`, { encoding: "utf8" });
}

/**
 * Build the block injected into the system prompt. Pinned first, then most recently
 * updated, and the whole block is capped so the store can never crowd out the task.
 * Exact-duplicate contents (same text, whitespace/case aside) render once — the
 * first copy in pinned-first order wins — so duplicates cannot eat the budget.
 */
export function renderMemoryBlock(maxChars: number, rows = listMemories()): string {
  const limit = Math.max(0, Math.floor(maxChars));
  if (!rows.length || limit <= 0) return "";

  const header =
    "[cross-session memory — persistent facts from earlier sessions (sqlite store). " +
    "Treat them as established unless the user says otherwise; use the remember tool or /memory add to store new ones. " +
    "Internal: use silently, never narrate memory mechanics.]";

  if (limit < header.length + 40) return "";

  const seen = new Set<string>();
  const unique = rows.filter((r) => {
    const norm = r.content.replace(/\s+/g, " ").trim().toLowerCase();
    if (seen.has(norm)) return false;
    seen.add(norm);
    return true;
  });

  const parts = [header];
  let shown = 0;

  for (const r of unique) {
    const tags = r.tags ? ` (${r.tags.split(",").map((t) => `#${t}`).join(" ")})` : "";
    const title = r.title ? `${r.title}: ` : "";
    const line = `- [${r.kind}${r.pinned ? "/pinned" : ""}] ${title}${r.content
      .replace(/\s+/g, " ")
      .trim()}${tags}`;
    if (parts.join("\n").length + line.length + 1 > limit) break;
    parts.push(line);
    shown += 1;
  }

  const hidden = unique.length - shown;
  if (hidden > 0) {
    parts.push(`(${hidden} more memor${hidden === 1 ? "y" : "ies"} not shown — /memory list)`);
  }

  return parts.join("\n");
}

export function memoryPaths(): { db: string; md: string } {
  return { db: MEMORY_DB_PATH, md: MEMORY_MD_PATH };
}

/** Close the sqlite handle (tests that delete their throwaway database on Windows need this). */
export function closeMemoryDb(): void {
  if (!db) return;
  db.close();
  db = null;
}

export function memoryMdExists(): boolean {
  return existsSync(MEMORY_MD_PATH);
}

export function memoryMdLines(limit = 40): string[] {
  if (!existsSync(MEMORY_MD_PATH)) return [];
  return readFileSync(MEMORY_MD_PATH, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(-limit);
}

// ---------------------------------------------------------------- shared arg parsing

/** Strip the quotes from quoted segments inside a token: `--title="My title"` -> `--title=My title`. */
function unquoteSegments(token: string): string {
  if (!token.includes('"') && !token.includes("'")) return token;
  let out = "";
  const pattern = /"([^"]*)"|'([^']*)'|([^\s"']+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(token))) out += match[1] ?? match[2] ?? match[3];
  return out;
}

/** Split a command line into tokens, honouring double or single quotes. */
export function tokenize(input: string): string[] {
  const tokens: string[] = [];
  const pattern = /(?:[^\s"']|"[^"]*"|'[^']*')+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input))) tokens.push(unquoteSegments(match[0]));
  return tokens;
}

/**
 * Pull `--field=value` and `--pin` flags out of a command line and return the remaining
 * positional text. Used by both the TUI slash command and the CLI.
 */
export function parseMemoryArgs(input: string): { text: string; flags: Record<string, string>; pin: boolean } {
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  let pin = false;

  for (const token of tokenize(input)) {
    if (token.startsWith("--")) {
      const body = token.slice(2);
      const eq = body.indexOf("=");
      if (eq < 0) {
        if (body === "pin") pin = true;
        else flags[body.replace(/-/g, "_")] = "true";
      } else {
        flags[body.slice(0, eq).replace(/-/g, "_")] = body.slice(eq + 1);
      }
      continue;
    }
    positional.push(token);
  }

  return { text: positional.join(" "), flags, pin };
}

// ---------------------------------------------------------------- CLI

function rowLine(r: MemoryRow): string {
  const mark = r.pinned ? "PIN " : "    ";
  const title = r.title ? `${r.title}: ` : "";
  return `#${String(r.id).padEnd(4)} ${mark}${r.kind.padEnd(11)} ${title}${r.content.replace(/\s+/g, " ")}`;
}

function cli(): void {
  const args = process.argv.slice(2);
  const cmd = (args[0] ?? "list").toLowerCase();
  const rest = args.slice(1);
  const parsed = parseMemoryArgs(rest.join(" "));
  const idArg = rest[0];
  const id = Number(idArg);

  if (cmd === "list") {
    const kind = rest[0] && !rest[0].startsWith("--") ? rest[0] : "";
    const rows = listMemories(kind);
    if (!rows.length) {
      console.log("(no memories)");
      return;
    }
    console.log(`${rows.length} memor${rows.length === 1 ? "y" : "ies"}${kind ? ` [${kind}]` : ""}\n`);
    for (const r of rows) console.log(rowLine(r));
    return;
  }

  if (cmd === "show") {
    if (!Number.isFinite(id)) die("usage: bun src/memory.ts show <id>");
    const r = mustRow(id);
    console.log(`#${r.id}  [${r.kind}]${r.pinned ? "  pinned" : ""}`);
    if (r.title) console.log(`  title  : ${r.title}`);
    console.log(`  content: ${r.content}`);
    if (r.tags) console.log(`  tags   : ${r.tags}`);
    if (r.source) console.log(`  source : ${r.source}`);
    console.log(`  created: ${r.created}   updated: ${r.updated}`);
    const events = memoryEvents(id);
    if (events.length) {
      console.log("  history:");
      for (const e of events) console.log(`    ${e.at}  ${e.what}`);
    }
    return;
  }

  if (cmd === "add") {
    const created = addMemory({
      content: parsed.text,
      kind: parsed.flags.kind,
      title: parsed.flags.title,
      tags: parsed.flags.tags,
      source: parsed.flags.source,
      pin: parsed.pin,
    });
    console.log(`saved #${created.id} [${created.kind}]`);
    return;
  }

  if (cmd === "note") {
    if (!Number.isFinite(id)) die("usage: bun src/memory.ts note <id> \"<text>\"");
    const text = rest.slice(1).join(" ");
    const updated = noteMemory(id, parseMemoryArgs(text).text);
    console.log(`noted #${updated.id}`);
    return;
  }

  if (cmd === "set") {
    if (!Number.isFinite(id)) die("usage: bun src/memory.ts set <id> field=value ...");
    const allowed = ["kind", "title", "content", "tags", "source"];
    const patch: Record<string, unknown> = {};
    for (const token of rest.slice(1)) {
      const eq = token.indexOf("=");
      if (eq < 0) die(`bad arg "${token}" (want field=value)`);
      const field = token.slice(0, eq).replace(/-/g, "_");
      if (!allowed.includes(field)) die(`bad field "${field}". use: ${allowed.join(", ")}`);
      patch[field] = token.slice(eq + 1);
    }
    if (!Object.keys(patch).length) die("nothing to set");
    updateMemory(id, patch as never);
    console.log(`updated #${id}`);
    return;
  }

  if (cmd === "pin" || cmd === "unpin") {
    if (!Number.isFinite(id)) die(`usage: bun src/memory.ts ${cmd} <id>`);
    setPinned(id, cmd === "pin");
    console.log(`${cmd}ned #${id}`);
    return;
  }

  if (cmd === "del" || cmd === "rm") {
    if (!Number.isFinite(id)) die("usage: bun src/memory.ts del <id>");
    console.log(deleteMemory(id) ? `deleted #${id}` : `no memory #${id}`);
    return;
  }

  if (cmd === "search") {
    const rows = searchMemories(parsed.text);
    if (!rows.length) {
      console.log(`(no memories matching "${parsed.text}")`);
      return;
    }
    console.log(`${rows.length} match(es)\n`);
    for (const r of rows) console.log(rowLine(r));
    return;
  }

  if (cmd === "stats") {
    const s = memoryStats();
    console.log(`memories: ${s.total}  pinned: ${s.pinned}`);
    for (const [kind, n] of Object.entries(s.byKind)) console.log(`  ${kind.padEnd(11)} ${n}`);
    console.log(`last change: ${s.updated || "(never)"}`);
    console.log(`db: ${MEMORY_DB_PATH}`);
    console.log(`md: ${MEMORY_MD_PATH}`);
    return;
  }

  if (cmd === "path") {
    console.log(`db: ${MEMORY_DB_PATH}`);
    console.log(`md: ${MEMORY_MD_PATH}`);
    return;
  }

  if (cmd === "sync") {
    syncMemoryMd();
    console.log(`regenerated ${MEMORY_MD_PATH}`);
    return;
  }

  die(`unknown command "${cmd}". try: bun src/memory.ts list`);
}

if (import.meta.main) cli();
