# Memory system design (v2)

Design notes for improving cross-session memory. The current store
(`src/memory.ts`, `~/.cucode/memory.db`, mirrored to `MEMORY.md`) stays; this
document says what to add to it, what to change around it, and why.

**Status, 2026-12-24: stages 1-4 are built** — summary column and index-only
injection, ranked word search with retrieval feedback, replacement and expiry
with stale marking, and merge-on-write. Not built: links and embedding search
(tier 1 below), which stays an upgrade rather than a requirement. The review
list is built as `memoryReview(days)` / `/memory review [days]`: active records
that recall never returned and whose last change is older than the cutoff.
`docs/memory.md` describes the behaviour as it now runs.

Measured starting point, this machine: 178 records, 5 pinned, the injected
block bounded by `config.memoryMaxChars`, retrieval by one substring test.

## Goals

1. **Cut prompt cost per step.** The whole store is pasted into every request.
   On an engine that re-reads its prompt each step, those bytes are paid again
   every step, so resident memory is not free text - it is latency.
2. **Find things by meaning, not by luck.** `searchMemories` asks whether one
   contiguous phrase appears in `title||content||tags||kind`. "engine update"
   cannot reach a record that says "engines updated via signed feed".
3. **Let facts be replaced and age out.** Two pinned records can both claim to
   describe the same subsystem, and only `order by pinned desc, updated desc`
   decides which one wins. Nothing expires.
4. **Stop duplicates at the door.** Dedup happens at render time on exact
   normalized text, so near-copies accumulate and eat the budget.
5. **Keep the local database.** One file, no server, no embedding model
   required, works offline, and tests already redirect it through
   `CUCODE_MEMORY_DB` / `CUCODE_MEMORY_DIR`.

## Verdict on the existing database

Keep it. `bun:sqlite` in WAL mode is already the merge point for concurrent
sessions, every read names its columns, and SQLite adds columns without
rewriting rows - so the v2 fields are additive, and an older cucode build still
reads a v2 database fine (it simply ignores the new columns). Two new side
tables and a `pragma user_version` ladder are the whole migration.

No vector index: at hundreds of records, loading every vector and scoring them
exactly costs microseconds, is exact rather than approximate, and needs no
maintenance. Approximate indexes start earning their keep in the tens of
thousands.

## Schema v2

```sql
-- v1 (unchanged): memories(id, kind, title, content, tags, source, pinned,
--                        created, updated), memory_events(n, mid, at, what)
alter table memories add column summary     text    not null default '';
alter table memories add column topic       text    not null default '';
alter table memories add column replaces    integer;          -- id this record supersedes
alter table memories add column replaced_by integer;          -- id that superseded this
alter table memories add column valid_until text    not null default '';
alter table memories add column stale       integer not null default 0;
alter table memories add column words       integer not null default 0;   -- for scoring
alter table memories add column hits        integer not null default 0;   -- recall feedback
alter table memories add column last_hit    text    not null default '';
alter table memories add column vec         blob;                          -- null = lexical only
alter table memories add column vec_model   text    not null default '';

create table if not exists memory_links(
  a integer not null, b integer not null, reason text not null default '');

create index if not exists memories_topic  on memories(topic);
create index if not exists memories_active on memories(replaced_by) where replaced_by is null;
```

`summary` is the short form shown in the prompt; `content` stays the full text,
stored verbatim and never clipped at render time. A record that supersedes
another keeps both rows: the old one stays for history and audit, and drops out
of the active set through `replaced_by`.

## Read path: index in the prompt, text on demand

`renderMemoryBlock` switches from full text to one line per active record:

```
[cross-session memory - index of persistent facts; use `recall` for full text]
* #12 [preference/ram] Never start another model without asking (free RAM is 0)
* #41 [decision/strata] Core update landed in terminal folder 2026-12-22
  #strata #engines (3 more in this topic)
(161 records not listed - /memory list, or recall by topic)
```

Rules: pinned first, then `topic` groups, then recency; superseded and stale
records excluded unless asked for; the budget spends itself on summaries, so a
store ten times larger costs the same to inject; the footer names what is
missing instead of silently truncating mid-sentence.

`recall` returns full text, the record's topic, its links, and a one-line
provenance (`source`, `created/updated`). Each hit bumps `hits` and
`last_hit`, which feeds ranking and the "never retrieved in 90 days" review
list (`memoryReview(days)` / `/memory review [days]`).

## Search: three tiers, chosen automatically

1. **Vectors**, when the provider answers `/v1/embeddings` (probed once at
   startup, like model detection, and remembered in config): cosine over the
   stored blobs after the topic/kind pre-filter, with a distance cut-off so a
   weak query returns nothing rather than noise.
2. **Lexical scoring**, the default and the offline floor: split the query into
   words, score every active record - a word in `title`/`tags`/`topic` counts
   more than one in `summary`, which counts more than one in `content`;
   all-words-matching outranks some-words-matching; recency, `pinned` and `hits`
   break ties. Plain code over the whole table, no new dependency.
3. **Substring**, the current behaviour, kept as the last resort and for
   quoted-phrase lookups.

Records saved without vectors stay lexical until a later save supplies them, so
switching providers never makes the store unreadable.

## Write path: one pass, dedup before insert

`remember` (and `/memory add`) becomes:

1. normalize; derive `summary` from the first sentence if the caller left it
   empty (derived once at write time, never at render time);
2. pre-filter candidates by topic/tags, then compare overlap - lexical Jaccard,
   or cosine when vectors exist;
3. above the merge threshold, **append into the existing record** and log a
   `merged` event instead of inserting a near-copy; below it, insert;
4. if the caller named `replaces`, set both sides and log `replaced`;
5. if the caller named `relates`, write `memory_links` rows;
6. return what happened (`merged into #367` / `saved as #368`), so the model
   learns not to file the same fact twice.

Batch form: one call taking several items, deduped in a single pass. The
per-item call is what lets two halves of one thought land as two records, which
is exactly the failure this design is fixing.

## Decay and provenance

- `valid_until` on facts that age on their own (engine versions, served model
  ids, ports). Startup marks them `stale` once past the date.
- `source` already names where a record came from. On startup, cheaply check
  the paths it mentions: a missing path marks the record `stale` and logs why.
- `memory_events` already records every mutation; the new event kinds
  (`replaced`, `merged`, `stale`) need no schema change.
- Stale records stay in the database and out of the injected index; `/memory
  stale` lists them for review, `/memory revive <id>` clears the flag.

## Tool and command surface

`remember` gains `summary`, `topic`, `replaces`, `relates`, `valid_until`, and
an `items` array for batch saves. `recall` gains `topic` and `include_stale`,
and returns full text plus links.

`/memory` gains `index` (what the prompt actually carries, and its byte count),
`replace <new> <old>`, `merge <a> <b>`, `stale`, `revive <id>`, and `rebuild`
(re-derive summaries and word counts after a migration or a schema change).

## Migration

A `pragma user_version` ladder inside `openDb()`: `0`/absent means a v1
database, run the v1→v2 step, set the version to 2. Idempotent, in-process, no
external tool, and safe to interrupt (each `alter table` statement is
independent).

Backfill in the same step, all mechanical, no model call:

- `summary` ← first sentence of `content`, capped at 120 characters;
- `words` ← word count of `title + " " + content`;
- `topic` ← the first tag, since tags already carry the grouping;
- `vec` stays null (tier 2 scoring works immediately);
- `MEMORY.md` regenerates from the new rows on the next `syncMemoryMd()`, and
  gains the summary line so the human-readable mirror matches the index.

Rollback is free: an older build reads a v2 file and ignores the extra columns.

## Making the saving visible

The stats popup already shows prompt tokens, cache share and prefill speed. Add
the injected block's byte count next to them. Then the claim "index-only
injection costs less per step" is a number in the same place the token counts
already appear, and it is measurable on the engines that re-prefill everything.

## Order of work

1. `summary` + index-only injection. Biggest cost win, no retrieval risk, and
   it fixes mid-sentence truncation.
2. Ranked word search. Biggest quality win, no new dependency.
3. Replace, expire, stale marking.
4. Merge-on-write and batch `remember`.
5. Links and recall feedback.
6. Embeddings when the provider offers them - an upgrade, never a requirement.

## Non-goals

No folder taxonomy, no approximate vector index, no second store for session
notes (the session log already exists; durable facts get promoted out of it),
no server, and no requirement that the model summarize well - every derived
field has a mechanical fallback.
