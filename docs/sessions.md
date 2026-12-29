# Sessions and session logs

Sessions are saved automatically with a UUID. The timestamp name is replaced
by an auto-generated title as soon as the first prompt arrives (see
[Naming](#naming)). On startup, cucode shows a Code mode / Chat mode chooser;
choosing Code mode restores saved tabs when available, and choosing Chat mode
continues in that same window with a persona chooser, so nobody ends up talking
to a persona they never picked.

## Snapshots

```text
~/.cucode/sessions/<id>.json
```

A snapshot includes messages, transcript entries, prompt history, queue, token
usage, model, and provider metadata. Snapshots are written when the session
starts, after every turn, and whenever a command changes the session, `/save`,
`/clear`, `/new`, `/resume`, a rename, a memory write, or a config reload.
`/quit` itself does not write one, but the last turn already did.

## Per-session logs

```text
~/.cucode/sessions/<id>.log
```

Session logs record prompts, attachments, tool activity, compaction, queue
events, and saves, the same events as the global action log, scoped to one
session. See [Logging](logging.md) for the global log.

## Transcript window and paging

```text
~/.cucode/sessions/<id>.entries
```

The transcript is kept in memory as a bounded window of about **500 rendered
lines**. Every entry is also appended, as one JSON line per entry, to the
append-only `.entries` log, the full history of the session.

- Once you are back at the live bottom, entries whose lines have scrolled far
  above the viewport are dropped from memory (they stay in the log).
- Scrolling up past the top of the window pages older entries back in from
  the log, one ~500-line batch per scroll action; `End` returns to the live
  bottom.
- The rendered lines are cached per transcript change, so scrolling itself
  re-renders nothing, it only re-slices the cached lines.
- The exit dump and `/resume` see the **full** history: the snapshot stores
  the current window plus a `pagedBase` count, and the log supplies the rest.
- `/clear` and `/new` truncate the log; pre-windowing sessions are seeded
  into it automatically on first resume.

## Commands

```text
/sessions                 list saved sessions
/resume [id|name|last]    resume a session in a tab; no arg opens a picker popup
/new [name]               open a new session tab (other tabs stay open)
/undo [n]                 roll back n prompt turns; no n opens a history picker
                          to rewind to or fork the chat at (see Forking the chat)
/jump                     pick a user message and scroll to it without rewinding
/save                     save the current session
/session                  show the current session
/session name <name>      rename the current session
/session log [n]          show the latest n log lines
/session path             show snapshot and log paths
```

## Resume behaviour

Resume refuses while a turn is streaming or compacting. It restores the saved
messages, transcript, history, and queue, then saves the session again.

On exit (`/quit`, Ctrl-C, Ctrl-D) cucode saves the session, leaves the
transcript on screen, and prints a footer with the exact relaunch command:

```text
session saved · cucode --resume <id>
```

Passing that id as a command-line flag resumes at startup, `cucode --resume
<id>` (or `--resume=<id>`, or the short form `-r`) is the launch-time
equivalent of `/resume`. With no id at all, bare `cucode --resume` / `cucode
-r` opens a picker popup over the chat listing the 20 most recently updated
sessions, date, name, id prefix, turn count, and model, so you choose the
one you mean instead of trusting "latest" (the sessions dir is shared across
projects and smoke tests, so the newest snapshot is often a mock test
session). Navigate it with ↑↓/PgUp/PgDn/Home/End, confirm the highlighted row
with Enter (while the input line is empty), close with Esc, or click a row.
Typing is never swallowed: characters land in the input line, and Enter then
runs what you typed as a command instead of resuming, so `/quit` at the
picker just quits. An ambiguous `/resume <prefix>` opens the same
picker filtered to the matches. Unrecognized flags are reported at startup,
with a *did you mean* hint when a known flag is one or two keystrokes away,
and then ignored.

`/resume last` and `cucode --resume last` name the last session *this folder*
was working on **in the running surface**: the newest record among the tabs this
directory left open for code or for chat in `tabs.json`, and only when this
folder has no layout of its own does it fall
back to the globally newest snapshot. The global newest used to be the whole
rule, and since the sessions dir is shared across every project and every
smoke test, "last" then often meant whatever mock session had written itself
most recently in someone else's window.

The restored system message is **replaced** with a freshly built one, so a
resumed session sees the current [cross-session memory](memory.md) store rather
than the snapshot from when it was saved.

`/new` opens a fresh conversation in a new tab and keeps the process, the
config, and the memory store; the other tabs stay open and keep their state
(including any in-flight turn). `/resume` loads into the current tab when that
tab is still empty, otherwise into a new tab. `/clear` resets the conversation
of the current session and drops the queue; the snapshot on disk is overwritten.

## Jumping to a message

`/jump` opens a centered picker listing the session's user messages, including
messages whose transcript rows have been paged out of the in-memory window. The
newest message is highlighted initially. Use ↑ / ↓, the mouse wheel, PageUp /
PageDown, or Home / End to move, Enter or a click to jump, and Esc to close.
Jumping only changes the transcript viewport: it does not cut the conversation,
rewrite model context, or restore the prompt into the input box.

## Forking the chat

A bare `/undo` (no n) opens a big centered picker listing every prompt
turn of the session: a scroll window over the list with a thumb when it
outgrows the box, each row showing the turn number, the `hh:mm:ss` stamp
of when the prompt was sent, and a one-line preview. The selection moves
with `↑` / `↓`, the mouse wheel, PageUp/PageDown or Home/End, and two keys
decide what happens at the highlighted row:

- **Enter** rewinds this tab: transcript, model context and the session
  entry log are cut back to just before that prompt, and the prompt
  lands in the input box ready to edit and resend. A plain click on a
  row does the same as Enter; Esc closes the picker.
- **f** forks: a new session tab starts with the conversation trimmed to
  that point and the picked prompt in its input box, while this tab
  continues untouched. The fork is a full session from the cut onwards,
  with its own id, a name suffixed ` (fork)`, its own snapshot file and
  its own append-only log.

Both branches share the conversation up to the picked point, and both
cuts only drop history from the end: everything before the point stays
byte-identical, so the provider's prompt prefix cache survives, and the
first resend after a rewind or a fork re-prefills only the tokens that
come after the cut.

## Tabs

The top header row shows one tab per open session, with a black gap between
sessions. By default, **Extended session view** adds a second bar below it:
**Chat** returns to the current conversation, **Stats** opens a full-size
session statistics view with session metadata, model/context details,
transcript and queue counts, and lifetime generation totals. The status bar's
ctx readout still opens the compact stats popup. The active session's
background shell jobs and running subagent workers
(a subtask) appear as tabs on that second row, after Chat and Stats. Other
sessions' subtask tabs are not shown there. Turning **Extended session view**
off in the config menu restores the original single strip, with session and
subtask tabs together.

The focused tab is an inverted block; unfocused tabs sit on the input box's
dark background. **A subagent worker tab is the exception: it is a yellow band**
(256-colour 226) with a dark glyph, the one colour the strip uses for nothing
else, so a delegated conversation is unmistakable beside the gray session tabs
and the `$` shell subtasks; even when focused it stays yellow (bold, not
inverted). Session tabs show up to 18 characters of their session name;
a subtask tab is labelled with the **task**, not the raw command: the `cd <dir> &&`
boilerplate every command is wrapped in and the trailing output pipes are
stripped, the launcher and a generic verb (`bun`, `run`, `x`) drop out in
favour of the program behind them, and a file argument contributes its bare
name, `cd /x && bun test tests/speed.test.ts 2>&1 | tail -5` becomes
`test speed.test`; a worker tab carries the opening words of its brief. When a strip cannot fit every tab, 3-column `◀`/`▶`
arrows scroll it; `▶` is pinned to the rightmost three screen columns (the
`+` new-session button sits before it) so it stays at the far right edge at
every scroll position. Click a session tab body to switch to it; click its `×` to
close it (a subtask's `×` kills the process, or stops the worker, instead). Closing a session tab
saves its snapshot and leaves it resumable; it never kills anything. A tab
whose turn is streaming shows the spinner as its mark; a tab waiting on a
shell-approval prompt shows `!`.

Clicking a **subtask tab body opens its output pane**: the transcript area
swaps the conversation for that job's own view, `shell 7 · <task> · running
42s`, the full command, and everything it has printed so far (the complete
result once it has exited). A worker's pane shows the same for a delegated
conversation: `subagent 1 · <task> · running 42s`, the brief it was handed,
what it said each round, and a capped excerpt of every tool result it read
(the reading stays over there; only the report enters the conversation).
The pane is read-only and belongs to the owning
session: `Esc`, a click in the pane, or clicking any session tab closes it and
shows the conversation again; clicking the same subtask tab again closes it
too. While the pane is open the subtask tab is highlighted instead of its
session tab.

A subtask tab retires itself once its result has been delivered into the
conversation, unless the user opened the pane at some point, in which case
the tab stays (with elapsed time frozen) until they close it with its `×`.

A session tab that is running background shell jobs advertises them: spinner
mark plus a `·$N` count on its label. While jobs exist, a live strip also sits
above the input box, one line per job:
`$ shell 7 · <task> · 42s  ↳ <last output line>` (the command shown without
its `cd` boilerplate). Only the **three newest** jobs get lines, a long
session accumulates dozens of finished ones, and the oldest are the least
interesting, with the rest counted on a summary row above:
`… +31 earlier jobs`. The strip refreshes as a job prints; a finished job's
result lands in the chat as a collapsed shell box (or at the next step
boundary if a turn is still running). A job still waiting behind the 16-task parallel budget shows
`queued` instead of an elapsed time (dimmed, no output yet) and starts on
its own as soon as a slot frees.

That summary row also carries a **`[ clear N completed ]`** chip whenever
finished jobs are still listed: clicking it drops every done job's strip line
and header tab in one go (running jobs stay, they are stopped one by one with
their own `×`), and confirms with `Cleared N completed shells.` on the status
row.

## Tab strip restore

Code and chat are two kinds of session, and an instance is one or the other:
the mode is chosen at startup, and the two surfaces keep **separate strips**.
On exit cucode records which tabs were open, the session ids in tab order plus
the active one, in `~/.cucode/tabs.json` under one key per folder **and
surface** (`<folder>` for code, `<folder>|chat` for chat), so instances working
in different folders, or the two surfaces of the same folder, never clobber each
other's strip. Choosing a mode at startup loads the tabs this folder had open in
**that** surface, in the same order, with the same tab active; ids whose snapshot
was deleted are skipped, and a surface that was never run here opens one fresh
tab. Nothing is restored before the mode is picked, which is why a chat instance
can never show a coding transcript. Crossing over with `/chat` or `/code` swaps
the whole instance: the running strip is saved under its own key and torn down
(shell jobs of that surface included), and the other surface's strip is loaded in
its place. `/resume <id>` and `/sessions` list only the running surface's
sessions, for the same reason. A `/resume <id>` or `--resume` given on the
command line loads into the current tab and takes precedence over the saved
layout. A broken or unreadable `tabs.json` never blocks startup: it is simply
treated as "no layout", and a failed write only loses the tab strip, never the
conversations.

## Naming

Session names are free text and are used for lookup: `/resume` matches an exact
id, an exact name, or a prefix of either. Ambiguous matches list the candidates
instead of guessing.

Sessions **auto-name themselves**: the moment the first prompt is submitted,
the timestamp name is replaced by a short title cut from the prompt (whitespace
and code fences collapsed, trimmed to a word boundary at 48 characters), so the
resume picker shows something meaningful right away. After each reply
completes, a small background model call regenerates the title from the live
conversation: the request carries the complete prompt - the frozen system head,
the whole history and the same tool array - with a title instruction appended
as the last user turn, so the engine continues the conversation and reads only
that short tail instead of resetting its KV state. The answer becomes a 2–6
word title (quotes and trailing punctuation stripped, capped at 60 characters),
so the tab keeps tracking what the session is about.
A manual
`/session name <name>`, or an explicit `/new <name>`, wins permanently: it
stops further renaming, and a rename that lands while the model title is in
flight beats it too. If the titling call fails, the previous name simply
stays. The naming state is saved with the session, so a resumed session keeps
auto-tracking; a session that predates auto-naming (still timestamp-named but
already carrying history) gets titled from its recent exchanges the moment it
is resumed. Every rename is recorded in the session log as `session_autotitle`.
