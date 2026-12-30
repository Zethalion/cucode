# Cross-session memory

The store as it runs today. It is **v2**: the prompt carries an index of one
line per record, `recall` returns the full text, search is ranked by word, and
facts can be replaced or given an expiry date. The design and its reasoning are
in [Memory system design (v2)](memory-design.md); the stages not yet built
(links, embedding search) are listed there.

Sessions end, facts should not. cucode keeps a persistent memory store that is
injected into the system prompt of every session.

## Where it lives

Memory is a **store**, and a store is a place, not one file for the whole
machine:

```text
<folder>/.cucode/memory.db             the coding agent's memory for that folder (default)
<folder>/.cucode/MEMORY.md             its readable mirror
<folder>/.cucode/memory/<persona>.db   a persona that chose "local" memory, one file per persona
~/.cucode/memory.db                    the global store
~/.cucode/MEMORY.md                    its readable mirror
```

A coding session uses this folder's store by default, so what cucode learns
about one repository never turns up as a fact about another, and a folder
started from scratch has a clean head. `/memory global` (or the **Memory scope**
row in the config menu) puts the coding agent back on the shared store; `/memory
local` returns it. Nothing is migrated and nothing is deleted by switching: the
facts stay in the file they were written to, and switching back finds them.

A chat persona decides the same question for itself when it is created, in the
third step of the persona wizard. **local** gives it a private database inside
the folder cucode was launched from, named after the persona, which is what lets
several personas share a folder without sharing a head, and lets the same
persona be a different person somewhere else. **global** shares the
machine-wide store file, and is what every persona written before the setting
has. Even a global persona keeps its facts in its own `persona:<name>` namespace:
the shared store is the database file, not a shared namespace.

`CUCODE_MEMORY_DB` / `CUCODE_MEMORY_MD` pin the store to one file and win over
every switch, which is what the tests and embedders rely on.

The database is the source of truth because memory is written from many sessions
(and by the model itself, through the `remember` tool). `MEMORY.md` is a readable
mirror; hand edits to it are lost on the next write. Every mutation also appends
an audit row, so `/memory show <id>` reports who changed what and when.

## Shape of the store

```text
memories(id, kind, title, content, tags, source, pinned, created, updated,
         summary, topic, replaces, replaced_by, valid_until, stale, words,
         hits, last_hit)
memory_events(n, mid, at, what)          -- audit trail
```

| Field | Meaning |
| ----- | ------- |
| `kind` | `note`, `preference`, `decision`, `fact`, or `reference` |
| `title` | optional short label |
| `content` | the fact itself; empty content is refused |
| `tags` | comma-separated, lower-cased, `#` stripped |
| `source` | provenance; defaults to the name of the session that wrote it |
| `pinned` | pinned entries are always listed first |
| `summary` | the one line the prompt carries; the first sentence, capped at 120 characters, derived at write time |
| `topic` | grouping key: what the caller named, else the first tag |
| `replaces` / `replaced_by` | the two sides of a supersession; both rows stay, the old one leaves the index |
| `valid_until` | ISO date the record stops being carried - for facts that age on their own |
| `stale` | set aside: kept on disk, not injected |
| `words` | word count, kept for scoring |
| `hits` / `last_hit` | retrieval feedback: what `recall` has returned, and when |

An unknown kind or empty content is rejected rather than silently stored. The
v2 columns are added by a `pragma user_version` ladder the first time the store
is opened: each column arrives in its own statement, the backfill is mechanical
(no model call), and an older cucode build still reads the result because every
change is an added column it ignores. `/memory index` reports the version it
found, so a silent migration can be checked rather than trusted.

## Injection into the system prompt

The memory block rides in the system prompt and then goes still:

- **Fresh session start**, a new (or resumed, or `/clear`ed) session begins
  with the block rendered from the current store, so the agent starts
  informed.
- **Frozen for the rest of the session**, the system message is the head of
  the provider's prompt prefix; rewriting it mid-session invalidates the
  whole KV cache and forces a full re-prefill. So nothing touches it while
  the session runs: memory edits (manager, `/memory add/del`, the
  `remember` tool) land in the store immediately but reach the prompt only
  at the next rebuild.
- **Re-rendered after compaction**, a compaction rewrites the conversation
  anyway, so the block is rebuilt from the current store there and stays.
- **Explicit commands**, `/system`, `/reload`, `/memory on|off|limit` and a
  config-menu save rebuild the prompt on purpose (you asked for it, the
  cache rebuild is the price).

What is injected is an **index**, not the records: pinned first, then by
recency, one line each, capped by `memoryMaxChars` so the store can never crowd
out the task. A line carries the id, the kind, whether it is pinned, the topic
and the summary - enough to decide whether to `recall` it. Chat mode is
tool-free, so its block says the lines are summaries only and does not advertise
`recall` or `remember` tools; chat prompts are saved as persona notes only when
they are substantive enough to be durable facts. The chat auto-save policy is a
setting: `prompts` (default) saves substantive user prompts only; `both` also
saves substantive assistant replies; `off` saves neither:

```text
* #367 [decision/pinned] Strata core update landed in the terminal folder (#strata #engines)
* #41 [fact/glimmer] Glimmer re-reads its whole prompt every turn (#glimmer)
(161 more records not listed — /memory list, or recall by topic)
```

The budget therefore spends itself on summaries, so a store ten times larger
costs about the same to inject, and a tight budget degrades to fewer lines
instead of cutting a record mid-sentence. Records that are superseded, marked
stale, or past their `valid_until` are not listed at all: they stay on disk for
audit and stop being stated as if they were current.

`/memory index` prints exactly what the prompt carries, with its character
count, so the cost is a number you can see rather than a claim.

## Writing: merge, replace, expire

- **Exact duplicate** of an existing record → merged into it (updated bumped, a
  late pin honoured), not stacked.
- **Near duplicate** — same kind, same topic or a shared tag, and word overlap
  past `MERGE_OVERLAP` — is merged the same way, and the tool says `Merged into
  memory #367` so the model learns not to file the thought a third time. This
  store's real failure was one thought written twice, both copies then paid for
  in every prompt.
- **`replaces: <id>`** (tool) or `/memory replace <id> "<text>"` (command)
  retires a fact: the old row keeps its place for audit and leaves the index. A
  deliberate replacement opts out of the merge, or the new fact would be
  appended under the old one instead of superseding it.
- **`valid_until: YYYY-MM-DD`** ages a fact out. The store marks it `stale` when
  the date passes, `/memory stale` lists what is set aside, and `/memory revive
  <id>` brings it back.

## Searching

`recall` and `/memory search` score each query word where it lands: title, tags
and topic count three, the summary two, the body one; a record that answers every
word outranks one that answers some; ties break by pin, then retrieval count, then
recency. Words are matched at a crude root and by prefix, so "engine update"
reaches a record written "engines updated via signed feed" - the exact miss the
old single-substring search could not get past. A quoted query still searches as
a phrase, and a query nothing scores falls back to the substring test, so the old
behaviour remains the floor rather than the only door.

## Commands

```text
/memory                       summary, paths, and usage
/memory manage                open the memory manager popup (see below)
/memory index                 what the prompt carries: the index lines and their cost
/memory list [kind]           list memories (pinned first, then newest)
/memory show <id>             one memory plus its change history
/memory add "<text>" [--kind=…] [--title=…] [--tags=a,b] [--summary=…] [--topic=…]
                             [--valid-until=YYYY-MM-DD] [--replaces=<id>] [--pin]
/memory note <id> "<text>"    append a line to an existing memory
/memory set <id> field=value  edit kind, title, content, tags, source, pinned
/memory pin <id>              keep a memory at the top of the injected index
/memory unpin <id>            stop pinning it
/memory del <id>              delete it
/memory search <text>         ranked word search over every kind
/memory stale                 records set aside: expired, marked, or superseded
/memory revive <id>           carry a set-aside record again
/memory review [days]         active records never retrieved and unchanged for days+ (default 90)
/memory replace <id> "<text>" retire a fact; it stays on disk for audit
/memory stats                 counts by kind, active count, retrieval totals, topic groups, last change
/memory path                  show the database and snapshot paths
/memory export                regenerate MEMORY.md without touching the DB
/memory on | off              include memory in the system prompt
/memory limit <chars>         injection budget (0 disables the block)
```

Quoted arguments keep their spaces: `--title="My title"` stores `My title`.

## The memory manager

`/memory manage`, or the config menu's **Memory → Records** row (Space or a
click on `manage…`), opens a popup window over the chat for browsing and
editing the store without leaving the TUI:

- **List**: every record, pinned first then newest, with kind, title and a
  one-line preview. `↑`/`↓` or the wheel move, `Enter` or a second click on
  the selected row opens it.
- **View**: the full record, content, kind, tags, source, pin state, and
  its change history. `Esc` returns to the list.
- **Edit / new**: a small form (kind, title, content, tags, pin). `Tab`
  moves between fields, `←`/`→` cycles the kind, `p` toggles pin, `Enter`
  saves, `Esc` discards. Content is required.
- Any mode: `n` new record, `e` edit the selection, `d` delete it, `p`
  pin/unpin. The button row at the bottom of the popup is clickable, and so
  are the record rows.

Saves and deletes go straight to the database (audit rows included) and
re-render the injected memory block immediately, so the next request already
sees them. `Esc` from the list closes the manager and lands back on the
config menu if you came from there.

## Model tools

The model gets the same store through two tools:

- `remember`, save a fact, preference, or decision that should outlive the session
- `recall`, search older entries

Both read and write the same database as `/memory`. See
[Tools and files](tools-and-files.md). The config menu's **Memory → Memory ops**
switch controls whether these operations appear in the transcript: **hide** is
the default (the tools stay internal machinery); **show** renders their calls
and results as collapsed tool boxes like any other tool result.

## Outside the TUI

The store can also be driven directly, which is handy for seeding it:

```powershell
bun run src/memory.ts add "Bun 1.4.4 is the runtime" --kind=fact --pin
bun run src/memory.ts list
bun run src/memory.ts show 1
bun run src/memory.ts search provider
bun run src/memory.ts note 1 "extra detail"
bun run src/memory.ts set 1 tags=runtime,env
bun run src/memory.ts pin 1
bun run src/memory.ts del 1
bun run src/memory.ts stats
bun run src/memory.ts sync
```

## Environment overrides

Paths are overridable for tests and separate profiles:

```text
CUCODE_MEMORY_DIR       directory for memory.db and MEMORY.md
CUCODE_MEMORY_DB        database file
CUCODE_MEMORY_MD        snapshot file
CUCODE_MEMORY           on/off: include memory in the system prompt
CUCODE_MEMORY_MAX_CHARS injection budget in characters
```

## Limits

- Search is lexical. It ranks by word and matches at a crude root, but it holds
  no meaning: a query of "not working" still scores on *working*. Embedding
  search is designed and not built (tier 1 of the design doc), and would be an
  upgrade rather than a requirement.
- Summaries are mechanical - the first sentence, capped. A record whose first
  sentence is its least useful line shows a weak index line; `--summary=` (or
  the field in the manager) fixes it, and `/memory index` is where you notice.
- `/memory del` also deletes that memory's audit rows, and there is no undo.
  Duplicates are caught at the door now - exact and near matches merge - so the
  model filing one fact twice lands as one record.
- The index rides in `messages[0]`, which compaction always keeps, so it is
  frozen for the session like the rest of the head: writes reach the prompt at
  the next rebuild, not mid-session. `/memory limit` and `/memory off` are the
  escape hatches, and `/memory index` says what either one is worth.
