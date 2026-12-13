# Transcript and scrolling

## Scrolling

The transcript can be scrolled back with `PageUp` / `PageDown`, jumped to the
top or bottom with `Home` / `End`, and scrolled with the mouse wheel. The status
row shows the scroll offset when the view is not at the bottom.

## The scrollbar

When the transcript overflows the visible area, a scrollbar is drawn on the
**right edge** of the transcript: track `│`, thumb `█`.

- Transcript text is truncated to `cols - 1` so it never reaches the bar.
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
<tok/s>  ·  ctx <used>/<max>  ·  <shell>  ·  <idle|streaming>
```

When applicable, it also appends:

```text
·  ↑<scroll-offset>  ·  queue <pending-count>
```

The token speed is measured while the model streams a reply. Context usage comes
from the provider's `usage.total_tokens` when available, otherwise from a local
estimate.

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

Wrapping measures visible characters, so styled text wraps at the same column as
plain text. File-read boxes and `@` attachments stay plain.

## Collapsed file reads

`read_file` results and `@` attachment contents are shown as a collapsed box of
up to 8 file lines. Click the box with the **left mouse button** to expand it;
click again to collapse it. The collapsed footer shows how many lines are hidden.

## Hidden reasoning

Reasoning streamed by the model is shown in its own transcript entry while it
arrives. `/think hide` hides those entries; `/reasoning` controls whether
reasoning is sent back to the provider — see
[Context and compaction](context-and-compaction.md).
