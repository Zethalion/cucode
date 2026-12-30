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
//   bun src/memory.ts review [days]          # active records never retrieved, older than days (90)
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
  /** Empty for code-mode memory; a persona id for tool-free chat memory. */
  persona?: string;
  pinned: number;
  created: string;
  updated: string;
  /** The one line the prompt index carries. Derived at write time, never at render. */
  summary: string;
  /** The grouping key: an explicit topic, else the first tag. */
  topic: string;
  /** Id this record supersedes, and the id that superseded this one. */
  replaces: number | null;
  replaced_by: number | null;
  /** ISO date the record stops being carried, empty = never. */
  valid_until: string;
  /** Out of the injected index, still in the database for audit. */
  stale: number;
  /** Word count of title + content, kept for scoring. */
  words: number;
  /** Retrieval feedback: how often `recall` has returned this record. */
  hits: number;
  last_hit: string;
}

export interface MemoryInput {
  content: string;
  kind?: string;
  title?: string;
  tags?: string;
  source?: string;
  /** Empty for code-mode memory; a persona id for tool-free chat memory. */
  persona?: string;
  pin?: boolean;
  /** Short index line. Derived from the content when left empty. */
  summary?: string;
  topic?: string;
  /** Id of the record this one replaces; both rows stay, the old one goes inactive. */
  replaces?: number;
  /** ISO date this record stops being carried (engine versions, ports, served models). */
  validUntil?: string;
}

function memoryDirectory(): string {
  return process.env.CUCODE_MEMORY_DIR || join(process.env.CUCODE_HOME || homedir(), ".cucode");
}

// These are live bindings: a test or embedding can change the environment
// after another module has already imported this file. refreshMemoryPaths()
// closes the old handle and updates both paths before the next operation.
export let MEMORY_DB_PATH = process.env.CUCODE_MEMORY_DB || join(memoryDirectory(), "memory.db");
export let MEMORY_MD_PATH = process.env.CUCODE_MEMORY_MD || join(memoryDirectory(), "MEMORY.md");

/**
 * Where a brain lives.
 *
 * Memory used to be one file for the whole machine, which made every coding
 * task inherit every other task's facts, and made a persona remember what the
 * coding agent had learned about a repository. A store is now chosen per
 * surface: the folder a coding session works in keeps its own, a persona can
 * keep its own file inside that folder, and the shared global store stays
 * where it always was for the people who want one brain across everything.
 */
export type MemoryStoreScope = "global" | "folder" | "persona";

export interface MemoryStore {
  dbPath: string;
  mdPath: string;
  scope: MemoryStoreScope;
  /** What `/memory path` says, so nobody has to guess which brain answered. */
  label: string;
}

/** An explicit CUCODE_MEMORY_DB pins the store: tests and the smokes own it. */
function storePinnedByEnv(): boolean {
  return process.env.CUCODE_MEMORY_DB !== undefined || process.env.CUCODE_MEMORY_MD !== undefined;
}

/** The machine-wide store, exactly where it has always been. */
export function globalStore(): MemoryStore {
  const dir = memoryDirectory();
  return {
    dbPath: process.env.CUCODE_MEMORY_DB || join(dir, "memory.db"),
    mdPath: process.env.CUCODE_MEMORY_MD || join(dir, "MEMORY.md"),
    scope: "global",
    label: "global",
  };
}

/** A folder's own store: `<cwd>/.cucode/`, the same root the folder's profiles use. */
export function folderStore(cwd: string): MemoryStore {
  const dir = join(cwd, ".cucode");
  return {
    dbPath: join(dir, "memory.db"),
    mdPath: join(dir, "MEMORY.md"),
    scope: "folder",
    label: `folder ${cwd}`,
  };
}

/**
 * A persona's own store inside the folder it was launched in, named after the
 * persona. Two personas in one folder are two separate brains, and the same
 * persona started in another folder starts clean there: the memory belongs to
 * the person and the place, not to the machine.
 */
export function personaStore(cwd: string, persona: string): MemoryStore {
  const dir = join(cwd, ".cucode", "memory");
  const slug = persona.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "persona";
  return {
    dbPath: join(dir, `${slug}.db`),
    mdPath: join(dir, `${slug}.MEMORY.md`),
    scope: "persona",
    label: `persona ${persona} · folder ${cwd}`,
  };
}

let activeStoreValue: MemoryStore = globalStore();

/** The store the memory module is reading and writing right now. */
export function activeStore(): MemoryStore {
  return activeStoreValue;
}

/**
 * Point the module at another store. Cheap and reversible: every opened file
 * keeps its own live handle, so switching folders, personas or scopes mid-run
 * never re-runs the migration ladder and never closes a handle another tab
 * might come back to. An env-pinned store refuses the switch on purpose.
 */
export function setActiveStore(store: MemoryStore): boolean {
  if (storePinnedByEnv()) return false;
  if (store.dbPath === activeStoreValue.dbPath && store.mdPath === activeStoreValue.mdPath) return true;
  activeStoreValue = store;
  MEMORY_DB_PATH = store.dbPath;
  MEMORY_MD_PATH = store.mdPath;
  return true;
}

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

/** How long an index line may be before it stops being a line. */
export const SUMMARY_MAX_CHARS = 120;

/**
 * The v2 columns. Each is added by its own statement, so a ladder interrupted
 * halfway leaves a database every cucode build can still read - and an older
 * build reading a v2 file ignores the extras.
 */
const V2_COLUMNS: [string, string][] = [
  ["summary", "text not null default ''"],
  ["topic", "text not null default ''"],
  ["replaces", "integer"],
  ["replaced_by", "integer"],
  ["valid_until", "text not null default ''"],
  ["stale", "integer not null default 0"],
  ["words", "integer not null default 0"],
  ["hits", "integer not null default 0"],
  ["last_hit", "text not null default ''"],
  // Persona scope is additive: existing v2 databases keep their records in
  // the code-mode namespace and gain an empty persona column.
  ["persona", "text not null default ''"],
];

/**
 * The mechanical summary: the first sentence, capped. Derived once, when the
 * record is written, so the renderer never has to think - and a record whose
 * caller wrote no summary still gets a line the index can show.
 */
export function deriveSummary(content: string, max = SUMMARY_MAX_CHARS): string {
  const flat = (content ?? "").replace(/\s+/g, " ").trim();
  if (!flat) return "";
  const stop = flat.search(/[.!?](\s|$)/);
  const first = stop > 0 ? flat.slice(0, stop + 1) : flat;
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first;
}

/** The grouping key: what the caller named, else the first tag. */
export function deriveTopic(topic: string, tags: string): string {
  const named = (topic ?? "").trim().toLowerCase().replace(/\s+/g, "-");
  if (named) return named;
  return (tags ?? "").split(",")[0]?.trim().replace(/^#/, "").toLowerCase() ?? "";
}

function wordCount(text: string): number {
  return (text ?? "").split(/\s+/).filter(Boolean).length;
}

/** Words that carry no meaning, so overlap between them proves nothing. */
const STOP_WORDS = new Set([
  "a", "an", "and", "at", "for", "from", "in", "into", "is", "it", "of", "on", "or", "that",
  "the", "their", "them", "then", "there", "this", "to", "was", "were", "when", "with", "without",
]);

/**
 * Cut a word to a crude root - no algorithm, just the suffixes this store's
 * queries actually differ by, with a floor so short words are left whole.
 * "engines" and "engine" meet; "uses" stays itself rather than becoming "us".
 */
function stem(word: string): string {
  if (word.length <= 4) return word;
  const cut = word
    .replace(/ies$/, "y")
    .replace(/(ations|ation|ements|ement|ings|ing|edly|ed|es|s)$/, "");
  return cut.length >= 3 ? cut : word;
}

/** Meaningful words, lowercased and rooted: the unit both dedup and search score on. */
function contentWords(text: string): Set<string> {
  return new Set(
    (text ?? "")
      .toLowerCase()
      .split(/[^a-z0-9_]+/)
      .map((word) => stem(word))
      .filter((word) => word.length > 2 && !STOP_WORDS.has(word)),
  );
}

/**
 * Whether any word in the set answers the query word. A word matches another
 * when one is the other's beginning, provided the short side is long enough to
 * mean something - this lets the query "engine update" reach a record written
 * "engines updated via signed feed", the miss the old substring search could
 * not get past.
 */
function setHits(set: Set<string>, word: string): boolean {
  if (set.has(word)) return true;
  // A prefix match only counts when the short side is at least 5 chars, so
  // entries shorter than that can never answer a query word; skipping them
  // turns the scan into a cheap pass over the long words only.
  if (word.length < 5) return false;
  for (const entry of set) {
    if (entry.length < 5) continue;
    if (entry.startsWith(word) || word.startsWith(entry)) return true;
  }
  return false;
}

/**
 * Per-record word sets, memoized by record id and validated against the fields
 * the sets are built from. searchMemories used to rebuild three sets for every
 * record on every query - the cost that made a 235-record store take tens of
 * milliseconds per recall. The cache turns that into one pass per record, and
 * a record whose text changed recomputes because the snapshot no longer matches.
 */
interface WordSets {
  title: string;
  tags: string;
  topic: string;
  kind: string;
  summary: string;
  content: string;
  headline: Set<string>;
  summaryWords: Set<string>;
  body: Set<string>;
}
const wordSetCache = new Map<string, WordSets>();

function wordSetsFor(r: MemoryRow): WordSets {
  const key = `${MEMORY_DB_PATH}#${r.id}`;
  const cached = wordSetCache.get(key);
  if (
    cached &&
    cached.title === r.title &&
    cached.tags === r.tags &&
    cached.topic === r.topic &&
    cached.kind === r.kind &&
    cached.summary === r.summary &&
    cached.content === r.content
  ) {
    return cached;
  }
  const sets: WordSets = {
    title: r.title,
    tags: r.tags,
    topic: r.topic,
    kind: r.kind,
    summary: r.summary,
    content: r.content,
    headline: contentWords(`${r.title} ${r.tags} ${r.topic} ${r.kind}`),
    summaryWords: contentWords(r.summary),
    body: contentWords(r.content),
  };
  wordSetCache.set(key, sets);
  return sets;
}

/** Jaccard overlap of two texts' meaningful words, 0..1. */
export function wordOverlap(a: string, b: string): number {
  const left = contentWords(a);
  const right = contentWords(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/**
 * How alike two records have to be to be the same record. High enough that two
 * distinct facts under one tag stay separate, low enough to catch what this
 * store actually does wrong: one thought filed as two records, each then paid
 * for in every prompt afterwards.
 */
export const MERGE_OVERLAP = 0.65;

/**
 * v1 -> v2, in-process and idempotent: add the columns, backfill the derived
 * ones mechanically (no model call, no network), stamp the version. 178 records
 * take milliseconds, and the backfill is the whole reason an index-only prompt
 * is safe to turn on: every existing record already has a line to show.
 */
function migrateV2(handle: Database): void {
  const version = Number((handle.query("pragma user_version").get() as { user_version?: number }).user_version ?? 0);
  const have = new Set(
    (handle.query("pragma table_info(memories)").all() as { name: string }[]).map((column) => column.name),
  );
  // Persona scope is an additive migration. It must also run on databases
  // already marked v2, otherwise an existing store has no column to query.
  if (version >= 2 && V2_COLUMNS.every(([name]) => have.has(name))) {
    ensureIndexes(handle);
    return;
  }
  for (const [name, type] of V2_COLUMNS) {
    if (!have.has(name)) handle.run(`alter table memories add column ${name} ${type}`);
  }
  ensureIndexes(handle);
  if (version >= 2) return;
  const rows = handle
    .query("select id, title, content, tags from memories")
    .all() as { id: number; title: string; content: string; tags: string }[];
  const backfill = handle.query("update memories set summary=?, topic=?, words=? where id=?");
  for (const r of rows) {
    backfill.run(deriveSummary(r.content), deriveTopic("", r.tags), wordCount(`${r.title} ${r.content}`), r.id);
  }
  handle.run("pragma user_version = 2");
}

/**
 * Indexes for the filters the read path pushes into SQL: topic and persona
 * grouping, and a partial index over the active set (replaced_by null) so the
 * prompt's active query stops scanning superseded rows. Idempotent, so it runs
 * on every open and a store already at v2 gains them without a version bump.
 */
function ensureIndexes(handle: Database): void {
  handle.run("create index if not exists memories_topic on memories(topic)");
  handle.run("create index if not exists memories_persona on memories(persona)");
  handle.run("create index if not exists memories_active on memories(replaced_by) where replaced_by is null");
}

/**
 * Facts that age on their own - engine versions, served model ids, ports. Past
 * their date they leave the injected index and stay in the database, with an
 * event saying why, so `/memory stale` can show them for review instead of
 * cucode quietly contradicting a newer fact every turn.
 */
function expireMemories(handle: Database): void {
  const today = new Date().toISOString().slice(0, 10);
  const gone = handle
    .query("select id, valid_until from memories where stale=0 and valid_until<>'' and valid_until<?")
    .all(today) as { id: number; valid_until: string }[];
  if (!gone.length) return;
  handle.run("update memories set stale=1 where stale=0 and valid_until<>'' and valid_until<?", [today]);
  const event = handle.query("insert into memory_events(mid,at,what) values(?,?,?)");
  for (const g of gone) event.run(g.id, now(), `expired valid_until=${g.valid_until}`);
}

// One live handle per store path. Switching stores is then a lookup, not a
// reopen: the v2 ladder runs once per file, and a tab that comes back to its
// own store finds the connection it already had.
const handles = new Map<string, Database>();

function refreshMemoryPaths(): void {
  // Only an explicit environment override re-points the store. Without it the
  // active store IS the truth, and re-deriving the path from CUCODE_HOME on
  // every call would drag every session back to the global file the moment it
  // switched to a folder or persona store.
  if (!storePinnedByEnv()) return;
  const dir = memoryDirectory();
  const nextDb = process.env.CUCODE_MEMORY_DB || join(dir, "memory.db");
  const nextMd = process.env.CUCODE_MEMORY_MD || join(dir, "MEMORY.md");
  if (nextDb === MEMORY_DB_PATH && nextMd === MEMORY_MD_PATH) return;
  const outgoing = handles.get(MEMORY_DB_PATH);
  if (outgoing) {
    try {
      outgoing.close();
    } catch {
      // A closed or externally closed handle must not block a path change.
    }
    handles.delete(MEMORY_DB_PATH);
  }
  MEMORY_DB_PATH = nextDb;
  MEMORY_MD_PATH = nextMd;
  activeStoreValue = globalStore();
}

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

function handleFor(path: string): Database {
  const open = handles.get(path);
  if (open) return open;
  mkdirSync(dirname(path), { recursive: true });
  const handle = new Database(path, { create: true });
  handle.run("pragma journal_mode = wal");
  handle.run(SCHEMA);
  // Registered before migrating: the ladder logs events, and logEvent reaches
  // the database through getDb(). Handing it the same handle back is the whole
  // difference between one open file and two.
  handles.set(path, handle);
  migrateV2(handle);
  expireMemories(handle);
  return handle;
}

function getDb(): Database {
  refreshMemoryPaths();
  return handleFor(MEMORY_DB_PATH);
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

/** Both sides of a replacement: the old record stays for audit, out of the index. */
function markReplaced(oldId: number, newId: number): void {
  getDb().run("update memories set replaced_by=? where id=?", [newId, oldId]);
  logEvent(newId, `replaced #${oldId}`);
}

export function addMemory(input: MemoryInput): MemoryRow {
  const content = (input.content ?? "").trim();
  if (!content) throw new Error("memory content is empty");
  const kind = guardKind(input.kind ?? "note");
  const stamp = now();
  const title = (input.title ?? "").trim();
  const tags = normalizeTags(input.tags ?? "");
  // Derived at write time, once: the index line, the grouping key, the word
  // count search scores against. Nothing here asks a model to be clever -
  // deriveSummary() takes the first sentence and caps it.
  const summary = (input.summary ?? "").trim() || deriveSummary(content);
  const topic = deriveTopic(input.topic ?? "", tags);
  const words = wordCount(`${title} ${content}`);
  const validUntil = (input.validUntil ?? "").trim().slice(0, 10);
  const persona = (input.persona ?? "").trim();
  const rows = listMemories(undefined, persona);

  // Same text twice is one memory: merge into the existing row (bump updated,
  // honour a late pin) instead of stacking duplicates that each eat a slice of
  // the injection budget.
  const norm = content.replace(/\s+/g, " ").toLowerCase();
  const twin = rows.find((r) => r.content.replace(/\s+/g, " ").toLowerCase() === norm);
  if (twin) {
    getDb().run(
      "update memories set updated=?, pinned=max(pinned, ?), summary=case when summary='' then ? else summary end, topic=case when topic='' then ? else topic end where id=?",
      [stamp, input.pin ? 1 : 0, summary, topic, twin.id],
    );
    logEvent(twin.id, "add merged duplicate");
    syncMemoryMd();
    return mustRow(twin.id);
  }

  // A near-copy is merged too - same kind, same topic or a shared tag, and word
  // overlap past the threshold. This store's actual failure was one thought
  // filed as two records, both carried in every prompt afterwards. A deliberate
  // replacement is never that accident: it opts out of the merge, or the new
  // fact would be appended under the old one instead of superseding it.
  const incomingTags = new Set(tags.split(",").filter(Boolean));
  const near = input.replaces
    ? undefined
    : rows.find((r) => {
        if (r.kind !== kind) return false;
        const related = (!!topic && r.topic === topic) || r.tags.split(",").some((t) => t && incomingTags.has(t));
        return related && wordOverlap(r.content, content) >= MERGE_OVERLAP;
      });
  if (near) {
    const merged = `${near.content}\n${content}`;
    getDb().run(
      "update memories set content=?, updated=?, pinned=max(pinned, ?), summary=?, words=?, tags=?, topic=case when topic='' then ? else topic end where id=?",
      [
        merged,
        stamp,
        input.pin ? 1 : 0,
        near.summary || deriveSummary(merged),
        wordCount(`${near.title} ${merged}`),
        normalizeTags(`${near.tags},${tags}`),
        topic,
        near.id,
      ],
    );
    logEvent(near.id, `add merged near (${Math.round(wordOverlap(near.content, content) * 100)}%)`);
    syncMemoryMd();
    return mustRow(near.id);
  }

  const statement = getDb().run(
    "insert into memories(kind,title,content,tags,source,persona,pinned,created,updated,summary,topic,valid_until,words,replaces) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    [
      kind,
      title,
      content,
      tags,
      (input.source ?? "").trim() || currentSource,
      persona,
      input.pin ? 1 : 0,
      stamp,
      stamp,
      summary,
      topic,
      validUntil,
      words,
      Number.isInteger(input.replaces) ? (input.replaces as number) : null,
    ],
  );
  const created = mustRow(Number(statement.lastInsertRowid));
  if (created.replaces) markReplaced(created.replaces, created.id);
  logEvent(created.id, `add kind=${kind}${created.pinned ? " pinned" : ""}${created.replaces ? ` replaces=#${created.replaces}` : ""}`);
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

/**
 * Every record, active or not, pinned first then most recently updated. Used by
 * the human-facing list, the mirror and dedup - things that should still see a
 * superseded or expired fact rather than pretend it never existed.
 */
export function listMemories(
  kind?: string,
  persona: string | null = "",
  opts: { active?: boolean; topic?: string } = {},
): MemoryRow[] {
  const filter = kind && kind !== "all" ? guardKind(kind) : "";
  const clauses: string[] = [];
  const values: string[] = [];
  // null means every namespace (used by the generated mirror); the default
  // empty string is the original code-mode store.
  if (persona !== null) {
    clauses.push("persona=?");
    values.push(persona);
  }
  if (filter) {
    clauses.push("kind=?");
    values.push(filter);
  }
  if (opts.topic) {
    clauses.push("topic=?");
    values.push(opts.topic);
  }
  // The active/inactive split is a SQL predicate, not a JS filter over every
  // full row: the store used to read all rows and drop superseded ones after
  // the fact, which is the scan the partial index exists to avoid.
  if (opts.active === true) {
    const today = new Date().toISOString().slice(0, 10);
    clauses.push("replaced_by is null and stale=0 and (valid_until='' or valid_until>=?)");
    values.push(today);
  } else if (opts.active === false) {
    const today = new Date().toISOString().slice(0, 10);
    clauses.push("(replaced_by is not null or stale=1 or (valid_until<>'' and valid_until<?))");
    values.push(today);
  }
  const where = clauses.length ? ` where ${clauses.join(" and ")}` : "";
  const statement = getDb().query(
    `select * from memories${where} order by pinned desc, updated desc, id desc`,
  );
  return statement.all(...values) as MemoryRow[];
}

/**
 * What the prompt may carry: not superseded, not marked stale, not past its
 * date. The distinction is the point of v2 - a replaced fact stays in the
 * database for audit and stops being stated to the model as if it were current.
 */
export function activeMemories(persona: string | null = ""): MemoryRow[] {
  return listMemories(undefined, persona, { active: true });
}

/** Records set aside for review: expired, marked stale, or superseded. */
export function inactiveMemories(persona: string | null = ""): MemoryRow[] {
  return listMemories(undefined, persona, { active: false });
}

/** Mark a record out of the index, or bring it back. */
export function setStale(id: number, stale: boolean): MemoryRow {
  getDb().run("update memories set stale=? where id=?", [stale ? 1 : 0, id]);
  logEvent(id, stale ? "marked stale" : "revived");
  syncMemoryMd();
  return mustRow(id);
}

/**
 * Word weights: where a match counts more than a match. A word in the title,
 * tags or topic is the record being about that word; in the summary it is the
 * record's headline; in the content it may be a passing mention.
 */
const FIELD_WEIGHTS = { headline: 3, summary: 2, body: 1 } as const;

/**
 * Ranked retrieval. The old path asked whether one contiguous phrase appeared
 * anywhere, so "engine update" could not reach a record saying "engines updated
 * via signed feed". This scores each word where it lands, prefers records that
 * match all of them, and breaks ties the way a person would: pinned, then
 * retrieved before, then most recent.
 *
 * A quoted phrase still searches as a phrase, and a query nothing scores falls
 * back to the substring test, so the old behaviour remains the floor.
 */
export function searchMemories(
  query: string,
  kind?: string,
  opts: { includeStale?: boolean; persona?: string | null; topic?: string } = {},
): MemoryRow[] {
  const q = (query ?? "").trim();
  const filter = kind && kind !== "all" ? guardKind(kind) : "";
  const persona = opts.persona === undefined ? "" : opts.persona;
  const topic = (opts.topic ?? "").trim().toLowerCase();
  // Topic is a SQL predicate too, so a topic-scoped recall only scores the
  // records in that group - and touchHits then bumps only what was returned,
  // not records that were filtered out after scoring.
  const pool = listMemories(undefined, persona, {
    active: opts.includeStale ? undefined : true,
    topic: topic || undefined,
  }).filter((r) => !filter || r.kind === filter);
  if (!q) return pool;

  const lower = q.toLowerCase();
  const phrase = /^"(.+)"$/.exec(lower)?.[1]?.trim() ?? "";
  if (phrase) {
    const inText = (r: MemoryRow) =>
      `${r.title} ${r.content} ${r.tags} ${r.kind} ${r.summary}`.toLowerCase().includes(phrase);
    const matches = pool.filter(inText);
    if (matches.length) return matches;
  }

  const wanted = [...contentWords(lower)];
  if (!wanted.length) return [];

  const scored = pool
    .map((r) => {
      const sets = wordSetsFor(r);
      const headline = sets.headline;
      const summary = sets.summaryWords;
      const body = sets.body;
      let score = 0;
      let covered = 0;
      for (const word of wanted) {
        const inHeadline = setHits(headline, word);
        const inSummary = !inHeadline && setHits(summary, word);
        const inBody = !inHeadline && !inSummary && setHits(body, word);
        if (inHeadline) score += FIELD_WEIGHTS.headline;
        else if (inSummary) score += FIELD_WEIGHTS.summary;
        else if (inBody) score += FIELD_WEIGHTS.body;
        if (inHeadline || inSummary || inBody) covered += 1;
      }
      // A record that answers the whole query beats one that answers part of it,
      // however well that part lands.
      if (covered === wanted.length && wanted.length > 1) score += FIELD_WEIGHTS.headline;
      return { row: r, score, covered };
    })
    .filter((hit) => hit.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.covered - a.covered ||
        b.row.pinned - a.row.pinned ||
        b.row.hits - a.row.hits ||
        b.row.updated.localeCompare(a.row.updated),
    );

  if (!scored.length) {
    // Nothing to score on: the substring test, as before, rather than nothing.
    // Filter the already-scoped pool so a fallback cannot leak another
    // persona's records into this persona's recall results.
    return pool.filter((r) =>
      `${r.title} ${r.content} ${r.tags} ${r.kind}`.toLowerCase().includes(lower),
    );
  }

  const found = scored.map((hit) => hit.row);
  touchHits(found.map((r) => r.id));
  return found;
}

/** Retrieval feedback: what recall returned, so ranking learns and decay can be reviewed. */
function touchHits(ids: number[]): void {
  if (!ids.length) return;
  const handle = getDb();
  const bump = handle.query("update memories set hits=hits+1, last_hit=? where id=?");
  for (const id of ids.slice(0, 10)) bump.run(now(), id);
}

export function getMemory(id: number): MemoryRow | null {
  return row(id);
}

export function memoryEvents(id: number): { at: string; what: string }[] {
  return getDb()
    .query("select at, what from memory_events where mid=? order by n")
    .all(id) as { at: string; what: string }[];
}

export function countMemories(persona: string | null = ""): number {
  const record = persona === null
    ? (getDb().query("select count(*) n from memories").get() as { n: number })
    : (getDb().query("select count(*) n from memories where persona=?").get(persona) as { n: number });
  return Number(record.n);
}

/**
 * The schema the file on disk carries (2 = v2). Reading it is how a test, or a
 * person with `sqlite3`, checks that the ladder ran instead of trusting that
 * it did - the migration is silent by design, and a silent migration that
 * never ran looks exactly like a working store until the first missing column.
 */
export function memorySchemaVersion(): number {
  return Number((getDb().query("pragma user_version").get() as { user_version?: number }).user_version ?? 0);
}

export interface MemoryStats {
  total: number;
  pinned: number;
  byKind: Record<string, number>;
  updated: string;
  /** Active records carried by the prompt, and how many were never retrieved. */
  active: number;
  neverRetrieved: number;
  /** Retrieval feedback totals, and the active topic groups. */
  hits: number;
  topics: Record<string, number>;
}

/**
 * One aggregate query instead of four separate round trips: the per-kind
 * counts, the pinned/hit totals, the active count and the never-retrieved
 * count all come back in the same GROUP BY result, and the topic groups come
 * from a second query over the active predicate. Analytics across sessions
 * now cost a couple of index-backed scans instead of a full-row read.
 */
export function memoryStats(persona: string | null = null): MemoryStats {
  const handle = getDb();
  const today = new Date().toISOString().slice(0, 10);
  const byKind: Record<string, number> = {};
  const topics: Record<string, number> = {};
  let total = 0;
  let pinned = 0;
  let active = 0;
  let neverRetrieved = 0;
  let hits = 0;
  let updated = "";
  const personaClause = persona === null ? "" : " and persona=?";

  const grouped = handle
    .query(
      `select kind, count(*) n, coalesce(sum(pinned),0) p, coalesce(sum(hits),0) h, ` +
        `coalesce(sum(case when hits=0 then 1 else 0 end),0) nh, ` +
        `coalesce(sum(case when replaced_by is null and stale=0 and (valid_until='' or valid_until>=?) then 1 else 0 end),0) a, ` +
        `max(updated) u from memories${persona === null ? "" : " where persona=?"} group by kind`,
    )
    .all(...(persona === null ? [today] : [today, persona]));
  for (const r of grouped as {
    kind: string;
    n: number;
    p: number;
    h: number;
    nh: number;
    a: number;
    u: string | null;
  }[]) {
    byKind[r.kind] = Number(r.n);
    total += Number(r.n);
    pinned += Number(r.p);
    hits += Number(r.h);
    neverRetrieved += Number(r.nh);
    active += Number(r.a);
    if (r.u && r.u > updated) updated = r.u;
  }

  const topicRows = handle
    .query(
      `select topic, count(*) n from memories where replaced_by is null and stale=0 and (valid_until='' or valid_until>=?)${personaClause} group by topic`,
    )
    .all(...(persona === null ? [today] : [today, persona])) as { topic: string; n: number }[];
  for (const r of topicRows) topics[r.topic || "(none)"] = Number(r.n);

  return { total, pinned, byKind, updated, active, neverRetrieved, hits, topics };
}

/**
 * The review list: active records that recall has never returned and whose
 * last change is older than `days`. This is the "never retrieved in 90 days"
 * review the design names - a record nobody asks for is either dead weight in
 * the index or a fact the model has stopped needing, and both are worth a
 * person seeing before it keeps costing prompt space.
 */
export function memoryReview(days = 90, persona: string | null = ""): MemoryRow[] {
  const cutoff = new Date(Date.now() - Math.max(1, days) * 86_400_000).toISOString().slice(0, 16).replace("T", " ");
  const today = new Date().toISOString().slice(0, 10);
  const clauses = ["hits=0", "updated<=?", "replaced_by is null", "stale=0", "(valid_until='' or valid_until>=?)"];
  const values: string[] = [cutoff, today];
  if (persona !== null) {
    clauses.push("persona=?");
    values.push(persona);
  }
  return getDb()
    .query(`select * from memories where ${clauses.join(" and ")} order by updated asc, id asc`)
    .all(...values) as MemoryRow[];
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
  refreshMemoryPaths();
  mkdirSync(dirname(MEMORY_MD_PATH), { recursive: true });
  const rows = listMemories(undefined, null);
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
    const state = r.replaced_by ? ` [replaced by #${r.replaced_by}]` : r.stale ? " [stale]" : "";
    lines.push(`## #${r.id} [${r.kind}]${r.pinned ? " [pinned]" : ""}${state}${r.title ? ` ${r.title}` : ""}`);
    lines.push("");
    // The summary first: it is the line the prompt actually carries, so the
    // human-readable mirror has to show it or the two drift apart.
    lines.push(`**Index line:** ${r.summary || deriveSummary(r.content)}`);
    lines.push("");
    for (const line of r.content.split(/\r?\n/)) lines.push(`> ${line}`);
    lines.push("");
    const meta: string[] = [`created ${r.created}`, `updated ${r.updated}`];
    if (r.topic) meta.push(`topic ${r.topic}`);
    if (r.tags) meta.push(`tags ${r.tags}`);
    if (r.valid_until) meta.push(`valid_until ${r.valid_until}`);
    if (r.hits) meta.push(`hits ${r.hits}`);
    if (r.source) meta.push(`source ${r.source}`);
    lines.push(`<!-- ${meta.join("  ")} -->`);
    lines.push("");
  }

  writeFileSync(MEMORY_MD_PATH, `${lines.join("\n")}\n`, { encoding: "utf8" });
}

/**
 * One record as the prompt sees it: id, kind, whether it is pinned, its topic,
 * and the line that stands in for its text. Full text is a `recall` away.
 */
export function indexLine(r: MemoryRow): string {
  const flags = [r.kind, r.pinned ? "pinned" : "", r.topic].filter(Boolean).join("/");
  const tags = r.tags
    ? ` (${r.tags.split(",").filter(Boolean).map((t) => `#${t}`).join(" ")})`
    : "";
  const line = (r.summary || deriveSummary(r.content) || r.content.replace(/\s+/g, " ").trim()).trim();
  const capped = line.length > SUMMARY_MAX_CHARS ? `${line.slice(0, SUMMARY_MAX_CHARS - 1)}…` : line;
  return `* #${r.id} [${flags}] ${capped}${tags}`;
}

/**
 * The block injected into the system prompt: one line per active record, not the
 * records themselves. The store used to be pasted whole, so every turn of every
 * session paid for all of it again - and on an engine that re-reads its prompt
 * each step those bytes are latency, not free text.
 *
 * Pinned records come first (the query order already puts them there), then by
 * recency. The budget spends itself on summaries, so a store ten times larger
 * costs the same to inject, and the footer names what is not listed instead of
 * cutting a record mid-sentence.
 */
export function renderMemoryBlock(
  maxChars: number,
  rows = activeMemories(),
  chat = false,
): string {
  const limit = Math.max(0, Math.floor(maxChars));
  if (!rows.length || limit <= 0) return "";

  // Two headers, because the budget is the user's setting and can be small. The
  // long one explains the index; the short one fits a tight budget so memory
  // degrades to a couple of lines instead of vanishing - which is what a single
  // long header did to a 300-character budget.
  // Chat mode is tool-free: it gets summaries only and must not advertise
  // `recall`/`remember` tools that do not exist there.
  const headerFull = chat
    ? "[cross-session memory — index of notes and facts from earlier chats; each line is a summary, not the full text. " +
      "Treat them as context unless the user says otherwise. Internal: use silently, never narrate memory mechanics.]"
    : "[cross-session memory — index of persistent facts from earlier sessions; `recall` returns the full text behind any line. " +
      "Treat them as established unless the user says otherwise; use the remember tool or /memory add to store new ones. " +
      "Internal: use silently, never narrate memory mechanics.]";
  const headerShort = chat
    ? "[cross-session memory — index of earlier-chat notes; each line is a summary. Internal: never narrate it.]"
    : "[cross-session memory — index of facts from earlier sessions; `recall` gives a line's full text. Internal: never narrate it.]";
  const header = limit >= headerFull.length + 40 ? headerFull : headerShort;

  if (limit < header.length + 40) return "";

  const parts = [header];
  let shown = 0;
  const listed = new Set<number>();
  // The footer is part of the block, so its room is taken before the lines are
  // laid out. Without that the block ran past the budget the setting promises -
  // 4 061 characters against a 4 000 cap - which is the same broken promise the
  // old mid-sentence truncation made, only smaller.
  const footerFor = (hidden: number) =>
    chat
      ? limit >= 600
        ? `(${hidden} more record${hidden === 1 ? "" : "s"} not listed)`
        : `(+${hidden} not listed)`
      : limit >= 600
        ? `(${hidden} more record${hidden === 1 ? "" : "s"} not listed — /memory list, or recall by topic)`
        : `(+${hidden} not listed — /memory list)`;
  const reserve = footerFor(rows.length).length + 1;

  // Running character count instead of re-joining the parts on every line:
  // the old check rebuilt the whole block as a string for each candidate, so a
  // long store paid O(n^2) string joins just to find where the budget ran out.
  let used = header.length;
  for (const r of rows) {
    // One line per record, whatever the caller passed: content-based dedup is
    // gone because it belongs at the door (addMemory merges near-copies), but a
    // record id must never take the budget twice.
    if (listed.has(r.id)) continue;
    const line = indexLine(r);
    // `used` is the joined length so far; adding this line's separator and text
    // gives the length the block would have, and the footer's room is reserved.
    if (used + 1 + line.length + reserve > limit) break;
    parts.push(line);
    used += 1 + line.length;
    listed.add(r.id);
    shown += 1;
  }
  const hidden = new Set(rows.map((r) => r.id)).size - shown;
  if (hidden > 0) {
    parts.push(footerFor(hidden));
  }

  return parts.join("\n");
}

/** What the prompt actually carries for memory, and what it costs in characters. */
export function memoryIndexReport(
  maxChars: number,
  persona: string | null = "",
  chat = false,
): { lines: number; chars: number; omitted: number } {
  const rows = activeMemories(persona);
  const block = renderMemoryBlock(maxChars, rows, chat);
  const lines = block ? block.split("\n").length - 1 : 0;
  return { lines, chars: block.length, omitted: Math.max(0, rows.length - lines) };
}

export function memoryPaths(): { db: string; md: string } {
  refreshMemoryPaths();
  return { db: MEMORY_DB_PATH, md: MEMORY_MD_PATH };
}

/** Close the sqlite handle (tests that delete their throwaway database on Windows need this). */
export function closeMemoryDb(): void {
  for (const handle of handles.values()) {
    try {
      handle.close();
    } catch {
      // Already closed elsewhere; the shutdown path has nothing left to save.
    }
  }
  handles.clear();
  // The word-set memo is per store path; a closed store's entries are dead
  // weight, so drop them with the handle.
  wordSetCache.clear();
}

export function memoryMdExists(): boolean {
  refreshMemoryPaths();
  return existsSync(MEMORY_MD_PATH);
}

export function memoryMdLines(limit = 40): string[] {
  refreshMemoryPaths();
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

  if (cmd === "review") {
    const days = Number(rest[0]) > 0 ? Number(rest[0]) : 90;
    const rows = memoryReview(days);
    if (!rows.length) {
      console.log(`(no active record has gone unretrieved for ${days}+ days)`);
      return;
    }
    console.log(`${rows.length} record(s) never retrieved and unchanged for ${days}+ days\n`);
    for (const r of rows) console.log(rowLine(r));
    return;
  }

  if (cmd === "stats") {
    const s = memoryStats();
    console.log(`memories: ${s.total}  pinned: ${s.pinned}  active: ${s.active}`);
    for (const [kind, n] of Object.entries(s.byKind)) console.log(`  ${kind.padEnd(11)} ${n}`);
    console.log(`retrieved: ${s.hits}  never retrieved: ${s.neverRetrieved}`);
    for (const [topic, n] of Object.entries(s.topics)) console.log(`  topic ${topic.padEnd(18)} ${n}`);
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
