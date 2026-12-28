# Transcript and scrolling

## Scrolling

The transcript can be scrolled back with `PageUp` / `PageDown`, jumped to the
top or bottom with `Home` / `End`, and scrolled with the mouse wheel. `/jump`
opens a picker of user messages and scrolls directly to the selected one. The
status row shows the scroll offset when the view is not at the bottom.

Collapsed tool boxes are capped at ten rows high. While a box is still
streaming/generating, overflowing output lives in a scrolling subwindow inside
the chat with its own inline scrollbar and auto-follows the newest rows; a
mouse wheel notch over it scrolls the box's window only and leaves the
surrounding transcript where it was. A finished collapsed box shows static
first rows, has no inner scroll, and a wheel notch over it scrolls the
transcript as usual.

## The scrollbar

When the transcript overflows the visible area, a scrollbar is drawn on the
**right edge** of the transcript: track `│`, thumb `█`.

- When the bar is shown the transcript is wrapped to `cols - 2`, leaving one
  blank column between the text and the bar; without the bar it uses the full
  terminal width.
- The bar occupies column `cols`, the last terminal column.
- The thumb length is proportional to the visible portion; its position tracks
  the current offset.
- A left click on the scrollbar column jumps the view to that position. Drag is
  not handled.

### How rows are written

`renderScreen()` returns the finished rows plus the scrollbar geometry, and
`rowUpdate()` in `src/ui.ts` writes one row at a time:

```text
position to (row, 1)  →  ESC[K (erase to end of line)  →  row content
```

The erase happens **before** the content and nothing is erased afterwards. That
matters because transcript rows are padded to the full terminal width to make
room for the bar in the last column: a trailing `ESC[K` written from the last
cell erases the bar itself on terminals that keep the cursor at the margin
(xterm, mintty), or erases the following row on terminals that wrap immediately
(Windows Terminal/ConPTY). Every row starts with an absolute cursor move, so no
wrap state can leak from one row into the next.

Only rows whose content actually changed are rewritten, which is what keeps
typing and streaming cheap.

## Speaker clocks

Conversation entries carry a wall-clock stamp, laid out as two fixed
columns: the **channel** on the left - speaker name on the first row, its
local `hh:mm:ss` directly below on the next - and the **chat** on the
right, which flows on unchanged beside the clock row:

```text
user     › fix the renderer
14:03:05
cucode   › done: patched src/ui.ts
14:03:12  the reply keeps streaming in its own column;
          the content column never shifts.
```

- The clock marks when the block started; a streaming reply keeps the stamp
  it was created with.
- File-read and tool boxes have no speaker line; they wear the clock in the
  box header instead (`read_file · 14:03:09 · 3 lines`).
- `info` notes and `error` lines stay bare.
- The full date-time (epoch milliseconds) persists in the session snapshot
  and the per-session `.entries` log; only the screen truncates to
  `hh:mm:ss` in the machine's local zone.
- Entries saved before stamps existed resume without a clock.

## Message queue

While a reply is streaming, pressing `Enter` queues the prompt instead of sending
it. Queued messages are sent after the current turn finishes, and the status row
shows the pending queue count.

```text
/queue            show queued messages
/queue recover    move the last queued message into the input line
/queue clear      clear the queue
```

`Ctrl-R` also recovers the last queued message. The queue is cleared by `/clear`,
and it travels with the session snapshot, so a queued message is still there when
the session is resumed.

## Bottom status row

The last terminal row always shows:

```text
<tok/s> <avg|live>  ·  ctx <used>/<max>  ·  <shell>  ·  <idle|spinner>
```

The speed readout is a button: clicking it flips between **avg** (the session
statistic: every token the session generated over the total time the model
spent generating) and **live** (throughput over the last 2 seconds, so bursts
and stalls show at once). Samples before 250 ms of generation are ignored,
dividing a handful of tokens by a few dozen milliseconds used to paint a huge
optimistic spike at stream start. When the request ends, the number is
calibrated with the provider's real counts: usage `completion_tokens` and, on
llama.cpp-style servers, the exact `timings` reported in the final chunk.

The mode segment is a button as well, and what it does depends on the surface.
In code it toggles **plan** and **build**. In chat there is no plan/build to
flip, so clicking `CHAT <persona>` opens the **persona chooser**, drawn by the
start window itself: wordmark, band and all, with the saved personas listed by
name and archetype, the one answering marked `answering now`, and a create row
at the end. `↑↓`, a digit or a click picks, typing a new name and pressing
`Enter` takes it through the creation wizard, and `Esc` puts the conversation
back exactly as it was. Changing persona starts a fresh chat conversation, which
is what a different person means; the session you were in stays resumable.

The chat row carries no thinking readout, and its click regions are computed
from the segments actually drawn rather than from a fixed list, so the shell and
mode buttons sit under their text instead of a separator to the right of it.

The session average deliberately counts **generation time only**: each
provider request is folded in as its first-token-to-last-token window (or the
engine's `timings.predicted_ms` when it reports one), so tool rounds, prefill
and idle time between turns never drag it down. The totals live on the tab
(`genTokensTotal` / `inferMsTotal`) and are saved with the session, so a
resumed session keeps its statistic. `/status` breaks it down further: session
average, the last request's average (comparable with the engine's own rate)
and the live window, plus the raw token/time totals. That same
`timings.prompt_per_second` gives the **prefill speed** (when the server does
not report it, cucode estimates it from `prompt_tokens / time-to-first-token`).

Both readouts are live while a turn streams: `tok/s` is computed off-thread
from token samples (about ten updates a second, `—` until the first tokens
arrive), and `ctx` grows with the generated answer on top of the request
size, snapping to the provider's exact usage figure when the turn ends.
Generated **tool-call text counts too**, native `tool_calls` deltas and the
DSML drafts the stream filter hides from the transcript, so the readouts keep
moving through a tool round instead of sitting frozen while the model drafts
its arguments.

While a turn is streaming, compaction is running, or background shell jobs are
still going, the mode slot shows an animated yellow braille spinner
(`⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏`, one frame per 120 ms) with `streaming`, `working`, or a
`· <n> bg` job count, so activity is visible even when the transcript is
quiet. A slow redraw tick only runs while something is actually busy.

When applicable, it also appends:

```text
·  ↑<scroll-offset>  ·  queue <pending-count>
```

Short one-line notices (attach confirmations, copies, renames) trail this
readout in yellow; a notice too long for the row takes the whole row until it
expires. Anything the row cannot show whole, multi-line command output like
`/help` or `/status`, or a line wider than the terminal, is written to the
chat transcript instead, where it can actually be read and stays in history.
Turn results worth keeping (compaction outcomes, session titles) go to the
transcript as `info` entries too.

The token speed is measured while the model streams a reply: token samples go to
a worker thread (`src/speedworker.ts`) that computes the per-request and
recent-window rates and posts back throttled updates, so the readout refreshes
at a steady pace even when chunks arrive in bursts; the session average is
computed on the main thread, which owns the session totals. Context usage
comes from the provider's `usage.total_tokens` when available, otherwise from a
local estimate.

## Markdown rendering

Transcript entries render Markdown with ANSI styling:

| Syntax | Rendering |
| ------ | --------- |
| `#` .. `######` headings | bold bright cyan |
| `**bold**` / `__bold__` | bold |
| `*italic*` / `_italic_` | italic |
| `~~strike~~` | strikethrough |
| `` `code` `` | yellow |
| ` ``` ` fenced blocks | green, fence markers hidden |
| `- item` / `1. item` | bright yellow bullet / number |
| `> quote` | dim with `│` bar |
| `---` rule | dim horizontal bar |
| `[text](url)` | underlined blue text, dim url |
| GFM tables (`| a | b |` + `|---|---|`) | framed columns with bold headers, `:---`/`---:`/`:-:` alignment, shrunk to fit the width |

Wrapping measures visible characters, so styled text wraps at the same column as
plain text. File-read boxes and `@` attachments stay plain.

## Collapsed file reads

`read_file` results and `@` attachment contents are shown as a collapsed box of
up to 8 file lines. Click the box with the **left mouse button** to expand it;
click again to collapse it. The collapsed footer shows how many lines are hidden.

Text tool boxes (read/write/edit/shell output) are drawn as a dark blue band,
header, content and hint lines all sit on the background, no lined border.
The band's left edge carries a colored half-block accent bar showing the task
family: **green** for reads (`read_file`, `glob`, `grep`), **red**
for writes (`write_file`, `edit_file`) and **yellow** for `shell`. Image boxes
keep the lined frame, and so does the expanded image preview popup: the
graphics would fight the background.

## File-edit diffs

`write_file` overwrites and `edit_file` replacements are file edits, so their
result boxes also carry a **line diff** of what changed: unchanged context
lines (dim), removals (red `- `) and additions (green `+ `), with long
unchanged runs collapsed to a `…` marker. New files have no diff, the box
already shows the whole content.

How the diff is drawn follows **Diff layout** in the config menu
(`config.diffMode`, env `CUCODE_DIFF_MODE`):

- `merged` (default): one unified column, removals above additions.
- `side-by-side`: old text in a left column, new text in a right one, split by
  a dim divider; change blocks pad the shorter side with blanks.

The layout only affects the transcript. The model always receives the diff as
plain unified text inside the tool result. Switching it re-lays out the whole
transcript, diffs already in the history included - the layout is chosen when
a line is drawn, not when the edit happens.

## Hidden reasoning

Reasoning streamed by the model is shown in its own transcript entry while it
arrives. `/think hide` hides those entries; `/reasoning` controls whether
reasoning is sent back to the provider, see
[Context and compaction](context-and-compaction.md).

Chat mode keeps its own copy of that switch. A persona is a person the user is
talking to, so `chatShowReasoning` (off by default, `/think show` while in chat,
or the **Show thinking in chat** row in the config menu) decides whether the
monologue is visible there, and turning the coding agent's thinking on for a
debugging session does not expose a persona. The assistant channel is labelled
to match the surface: `cucode ›` in code mode, the persona's own name in chat.
