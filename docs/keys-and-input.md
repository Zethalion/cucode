# Keys and input

## Keyboard map

| Key | Action |
| --- | ------ |
| `Enter` | send the current prompt; in the `@` popup, insert the selected file and send; in an empty input box after a stopped turn (interrupted stream, dismissed `ask_user`, guardrail stop, or an empty model reply after one silent retry), resume the model from the context already on the wire |
| `Shift+Enter` | insert a newline into the input without submitting; the box grows one row per newline, up to 10 rows, then scrolls with the cursor (needs a terminal that can tell the two keys apart: cucode auto-enables the kitty keyboard protocol on terminals that answer its startup query, where Shift+Enter then arrives as its own code; on plain terminals both keys send the same byte and Enter wins) |
| Paste / `Ctrl-V` | multi-line pastes land in the input as one block (bracketed paste); `Ctrl-V` also reads the system clipboard; press `Enter` to send |
| `ESC` | close the innermost open window (config menu, memory manager, shell/resume picker, `@` popup, next-steps popup, shell output pane); while streaming press twice to interrupt the reply; otherwise open / close the config menu |
| Click `cucode` (top left) | open the config menu; click again to close it |
| `PageUp` / `PageDown` | scroll the transcript back / forward |
| `Home` / `End` | jump the input caret to the start / end of the input box |
| `Ctrl-Home` / `Ctrl-End` | jump to the top / bottom of the chat transcript |
| Mouse wheel | scroll the transcript up / down; over a collapsed box still streaming/generating it scrolls that box's capped subwindow instead |
| Scrollbar click | jump the transcript view to the clicked position |
| `Ctrl-R` | recover the last queued message into the input line |
| `Ctrl-C` | interrupt a streaming reply; quit when idle |
| `Ctrl-D` | quit |
| `←` / `→` | move the input cursor |
| `Ctrl-←` / `Ctrl-→` | jump to the previous / next word |
| `Backspace` | delete the character before the cursor and update `@` matches |
| `Delete` | delete the character after the cursor and update `@` matches |
| `Insert` | toggle insert / overwrite typing (see "Cursor modes" below) |
| `↑` / `↓` | in the `@` or `/` popup: choose a match; otherwise recall prompt history |
| `Tab` | in the `@` popup: insert the selected file; in the `/` popup: insert and cycle commands; otherwise complete `/` commands or move between config fields |
| `Enter` | save the config menu |
| Left mouse click | expand or collapse a collapsed tool/file-read box |
| Header tab click | switch to that session tab; a subtask tab (shell job or subagent worker) opens its output pane |
| Header `×` click | close a session tab, or kill a running shell subtask / stop a running worker |
| `Esc` in a shell output pane | close the pane, back to the conversation |
| Job strip `[ clear N completed ]` | drop every finished subtask of this tab at once |
| Status `bash (git)`/`pwsh` click | open the tool-shell picker (↑↓/1/2 choose, Enter sets, Esc closes) |
| Status tok/s click | flip the speed readout between session average and live window |

## Cursor modes

`Insert` toggles how the cursor looks and how typing edits the input line:

- **Insert (default)**: the terminal cursor is a full bright-white blinking
  block; typing shifts the text right.
- **Overwrite**: typing replaces the character under the cursor. The block
  is drawn by cucode itself as a full-size dithered checkerboard (`▒`) over
  that character, blinking on a 500 ms cadence, the real terminal cursor
  hides while the input box has focus and returns (as the white block)
  whenever a popup or menu takes it.

The mode is per session tab, starts as insert, and needs no config.

## The input box

The input area is a borderless multi-line box with a dark gray background and
bright white foreground. Long prompts wrap across the box, newlines are
preserved, and the cursor remains visible. Editing supports `←` / `→`,
`Ctrl-←` / `Ctrl-→`, Backspace to delete left of the cursor, and Delete to
delete right of it. The box grows upward from the bottom of the screen and shows
up to ten content rows (or `rows - 5` on short terminals); older rows
scroll inside the box while you type. When the prompt overflows the box,
its right edge becomes a one-cell scroll track (thumb █, track │,
mirroring the transcript bar): the text re-wraps one column narrower so
nothing hides under the bar, and the thumb shows where in the prompt the
visible slice sits.

Screen updates are incremental, only rows whose content changed are rewritten,
which keeps typing and streaming flicker-free. See
[Transcript and scrolling](transcript.md) for the row writer details.

## Prompt history

Outside the config menu, `↑` / `↓` navigate the history of submitted prompts
and slash commands: `↑` recalls the previous line and `↓` recalls the next.
Recalled history lines can be edited and submitted as new input.

What was in the box when browsing started is kept, and comes back when `↓`
returns past the newest entry. An accidental `↑` in the middle of typing no
longer deletes the prompt in progress — and it cannot leave an old prompt
sitting in the box for `Enter` to process a second time, in full. The first `↑`
away from the bottom says so on the status line ("Browsing history — your draft
is kept; ↓ brings it back"), because while browsing the box is showing text that
is not yours. The draft is dropped when something is actually sent, and `↓` at
the bottom does nothing.

The next-step suggestions follow the same rule: accepting one while a draft is
typed adds the suggestion underneath it instead of swapping it over the top.
cucode adds to a prompt; it does not rewrite one.

## Slash-command completion

Outside the config menu, pressing `Tab` completes the current `/` command. Type
a prefix such as `/comp` and press `Tab` to expand it to the first matching
command; repeated `Tab` advances through matching command names where applicable.

Typing `/` also opens a selection box above the input. The list contains the
commands available on the current surface, including plugin commands, and
narrows as you type. `↑` / `↓` browse the matches, `Enter` runs the highlighted
command, `Tab` inserts it without sending and cycles on repeated presses, and
`Esc` closes the box. Once a space starts command arguments, the picker closes
and `Enter` submits the typed command.

## Interrupting a reply

While a reply is streaming, the first `ESC` arms the interrupt ("Press ESC again
to interrupt") and a second consecutive `ESC` aborts the reply; any other key
cancels the armed state. **An open window outranks the interrupt**: while the
config menu, the memory manager, the shell/resume picker, the `@` popup, the
next-steps popup or a shell output pane is up, `ESC` closes (or steps out of)
the innermost layer instead of counting toward the stop, even mid-generation,
when inference keeps running behind the overlay. Only with focus back on the
conversation does the next `ESC` arm the interrupt. During manual compaction
`ESC` does nothing but report the state. When idle, a single `ESC` opens the
config menu as usual. `Ctrl-C` interrupts a streaming reply and quits when
idle. An interrupted reply keeps its partial text in context; pressing `Enter`
in the empty input box resumes the model from that partial turn.
 (the engine cut its stream mid-thinking or
bled the answer into the reasoning channel) is retried once silently; if it
repeats, cucode names the stall in the status line and the same empty-`Enter`
resume applies. A session saved while a stop still awaits resume keeps that
affordance across restart and `/resume`.
