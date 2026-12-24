# Cross-session memory

The store as it runs today. For the proposed v2 (summary index in the prompt,
ranked search, replacement and expiry, merge-on-write) see
[Memory system design (v2)](memory-design.md).

Sessions end, facts should not. cucode keeps a persistent memory store that is
injected into the system prompt of every session.

## Where it lives

```text
~/.cucode/memory.db     sqlite database, the source of truth
~/.cucode/MEMORY.md     generated snapshot, rewritten on every change, do not hand-edit
```

The database is the source of truth because memory is written from many sessions
(and by the model itself, through the `remember` tool). `MEMORY.md` is a readable
mirror; hand edits to it are lost on the next write. Every mutation also appends
an audit row, so `/memory show <id>` reports who changed what and when.

## Shape of the store

```text
memories(id, kind, title, content, tags, source, pinned, created, updated)
memory_events(n, mid, at, what)          -- audit trail
```

| Field | Meaning |
| ----- | ------- |
| `kind` | `note`, `preference`, `decision`, `fact`, or `reference` |
| `title` | optional short label |
| `content` | the fact itself; empty content is refused |
| `tags` | comma-separated, lower-cased, `#` stripped |
| `source` | provenance; defaults to the name of the session that wrote it |
| `pinned` | pinned entries are always injected first |

An unknown kind or empty content is rejected rather than silently stored.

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

Pinned entries come first, then most recently updated, capped by
`memoryMaxChars` so the store can never crowd out the task. Entries that did
not fit are reported as a count.

## Commands

```text
/memory                       summary, paths, and usage
/memory manage                open the memory manager popup (see below)
/memory list [kind]           list memories (pinned first, then newest)
/memory show <id>             one memory plus its change history
/memory add "<text>" [--kind=note|preference|decision|fact|reference] [--title=…] [--tags=a,b] [--pin]
/memory note <id> "<text>"    append a line to an existing memory
/memory set <id> field=value  edit kind, title, content, tags, source, pinned
/memory pin <id>              keep a memory at the top of the injected block
/memory unpin <id>            stop pinning it
/memory del <id>              delete it
/memory search <text>         case-insensitive search over every kind
/memory stats                 counts by kind and last change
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
[Tools and files](tools-and-files.md).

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

- Search is a plain SQL `LIKE` substring match over title, content, tags, and
  kind. It is case-insensitive but not semantic, and a multi-word query only
  matches when the words appear together in order.
- `/memory del` also deletes that memory's audit rows, and there is no undo and
  no duplicate check: the model can save the same fact twice.
- The memory block is part of `messages[0]`, which compaction always keeps, so a
  large store with a generous budget permanently reduces the room left for
  conversation. `/memory limit` and `/memory off` are the escape hatches.
