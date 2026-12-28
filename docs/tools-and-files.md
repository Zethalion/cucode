# Tools and files

## Available tools

| Tool | Description |
| ---- | ----------- |
| `read_file` | Read a text file with numbered lines |
| `write_file` | Write a full file, creating parent directories |
| `edit_file` | Replace an exact snippet without rewriting the whole file |
| `glob` | Find files matching a glob pattern |
| `grep` | Search file contents with a regular expression |
| `shell` | Run a command through Git Bash or pwsh |
| `remember` | Save a fact, preference, or decision to the cross-session memory store (its first sentence becomes the index line the prompt carries) |
| `recall` | Read the full text behind the memory index, ranked by word rather than by phrase |
| `skill` | Load one installed skill's full instructions by exact name |
| `ask_user` | Pause the turn and put a question with 2-6 choices to the person |
| `subagent` | Hand one bounded reading task to a fresh conversation and take back its report |

`ask_user` renders cucode's own selectable popup - arrows or a digit pick,
Enter sends, Esc closes it - and the answer returns as the tool result
(`User answered: ...`). The box is drawn by cucode, never by the provider, so
the choice looks and behaves the same on every model, and long options wrap
across rows instead of being cut off. Three ways out, each meaning something
different:

- **A row** - the model's own option, sent as the answer.
- **The last row, always cucode's**: `you decide - proceed on your own
  judgment`. The decision goes back to the model, which must name the course it
  took. A model that already offered such an option gets no duplicate row.
- **The input box**, which stays live under the open box: type and press Enter
  and your own words become the answer, without queueing a second message.

Esc is a fourth thing again: it closes the box and **stops the turn**, because
the floor went back to the person. The model is told not to re-ask, not to pick
a course, and not to carry on. Pressing `Enter` in the empty input box after
that resumes the model from the dismissal tool result already in context.

`/tools` lists them inside the TUI, each with its current on/off state. Every
one of them can be switched off from the config menu's **Tools** tab (or for a
single run with `CUCODE_DISABLE_TOOLS=grep,shell`): an off tool is left out of
the request, named as unavailable in the system prompt, and refused if the model
calls it anyway. See
[Built-in tool switches](configuration.md#built-in-tool-switches). Tools served
by an MCP server are separate and toggled per server on the **MCP** tab.

## How tool calls run

Tool calls run in the current workspace. The harness sends tool results back as
`tool` messages and loops until the model returns a normal answer. Output is
capped by `maxToolOutputChars`, and the turn stops on repeated identical calls or
too many steps/tool calls, see [Guardrails](configuration.md#guardrails).

### The workspace boundary

cucode was called for one folder, and inside it the model acts freely: no
prompts, no confirmations, whatever the task needs. Anything it would **write**
outside that folder stops first and asks:

```text
? write_file wants to write OUTSIDE the workspace: C:\Users\you\notes\x.md [new file]  [y] once · [a] always this folder · [N] deny
```

- `y` allows that one call.
- `a` allows it and every later write into the same folder, for as long as the
  tab lives. The approval is held on the tab and never written to
  `config.json`, so closing the tab forgets it instead of quietly following the
  project into the next session. `/outside forget` drops the list early.
- `n` or `Esc` refuses: nothing is written, and the model gets a refusal it can
  act on ("keep the change inside the workspace, or ask the user to approve
  that path") rather than a stack trace.

**Reads stay free everywhere.** `read_file`, `glob` and `grep` may look anywhere
on the machine — a session legitimately needs its own `~/.cucode` or a sibling
checkout — but the first read in a new outside directory prints one line in the
chat, so outside browsing is never invisible.

The **shell is not a side door**: a command is treated as a write when it
redirects to a file (`>`, `>>`, `2>`), names a mutating verb (`cp`, `mv`, `rm`,
`mkdir`, `tee`, `sed -i`, `git worktree add`, …) or an unknown verb plus an
outside path, or moves the working directory (`cd ..\other`, `git -C ..\other`,
`tar -C`, `unzip -d`) — after which every relative path in that line lands
outside too. A command that stays inside runs without a word.

Set `/outside allow` (or `CUCODE_ALLOW_OUTSIDE_WORKSPACE=1`) to switch the
boundary off for a session; the setting is `allowOutsideWorkspace` on the
config menu's Behaviour tab. In `cucode web` there is no approver to answer the
prompt, so an outside write there is refused with the reason and the model
retries inside the workspace.

The memory tools are exempt from the boundary either way: `remember` and
`recall` address the sqlite store in `~/.cucode`, not a workspace path, and
cucode's own session, settings and log files move with it. Their calls and
results stay out of the transcript by default; turn them visible with the
config menu's **Memory → Memory ops** switch (or `CUCODE_SHOW_MEMORY_OPS=on`).

## Agent modes

Each tab carries an agent mode (`plan` or `build`, default `build`) shown in the
status bar in two distinct colours: `PLAN read-only` cyan, `BUILD read-write`
green. Click the indicator or `/mode plan|build` to switch. In **plan** mode the
write tools (`write_file`, `edit_file`, `shell`) are neither offered to the model
nor accepted if a call arrives anyway; read tools and MCP tools stay available.
**build** mode offers everything.

Switching the mode never rewrites the head system prompt: the KV prefix stays
byte-identical. Instead a system note at the *tail* of the conversation
(`Mode changed this session: ...`) is appended or replaced, and re-armed after
compaction, `/clear`, undo, fork, restore and resume. The mode is saved with the
session, so a resumed tab comes back in the mode it was left in.

## Shell

`shell` resolves to Git Bash by default, or pwsh with `/shell pwsh`. On Windows
`bash` always means the installed Git Bash, not WSL's
`C:\Windows\System32\bash.exe`.

In `auto` mode only genuinely destructive commands confirm: disk format,
shutdown, `git reset --hard`, recursive deletes outside `tmp`/`temp` paths,
and process kills that target cucode's own PID or the local inference
server's PID (kills of anything else, including `kill %1` of the agent's
own jobs, run freely). `/shellmode confirm` asks before every command.

## Parallel tasks

All tool calls share one global budget of **16 running tasks** - file
tools, MCP calls and live shells together, not per kind. Tool calls the
model issues in one step start concurrently; a command that finishes
inside the grace period answers inline, anything slower moves to the
background (its output lands in the conversation at the next step
boundary). A 17th task stacks in a FIFO queue and spawns as soon as a
slot frees - the monitor strip shows it dimmed as `queued`, and the tool
result says so too. Inference never waits on the queue: background jobs
hold their slot across steps and the turn loop only awaits its own calls.
Closing a queued job's tab cancels it before it ever spawns.

## Attaching files with `@`

Prefix a path in the prompt to attach that file automatically:

```text
Explain @src/main.ts
Review @README.md and @package.json
Read @"my notes.md"
```

The file is read like the `read_file` tool, numbered and bounded by the tool
output limit, then injected into the user message. The transcript shows an
`Attached @...` line. Unreadable files produce an info message and a "Could not
read" block in the prompt; they do not crash the turn.

`@` parsing is word-boundary based, so paths with spaces should be quoted.

## Image previews

`@`-references and `read_file` results for image files (`.png`, `.jpg`,
`.jpeg`, `.gif`, `.webp`) are handled on two tracks. **You** get the picture
rendered in the chat, in-terminal. The **model** actually sees the image too
(default on, `Image vision` in the config menu): cucode decodes the file, and
before sending it to the provider scales it and re-encodes it on the fly
(`src/image.ts`), so the pixel data in the conversation is a downscaled JPEG,
not the full-resolution original on disk. With image vision off the model
instead receives a short text note, while the preview track below still
renders the picture for you. For the previews cucode probes the terminal at
startup and picks the best protocol it answers to:

| Protocol | Terminals | How |
| -------- | --------- | --- |
| kitty graphics | kitty, WezTerm, ghostty, Konsole | cached RGBA images placed over cell rectangles (`ESC[?u` probe) |
| Sixel | Windows Terminal (DA1 answers `;4`) | pixel bands at the cell grid from the `16t` size query; each ~48px band is its own DCS with its own 255-color median-cut palette, so tall images are effectively truecolor |
| half-blocks | everything else | truecolor `▀` glyphs, 1px per column, 2px per row |

Pin one with `CUCODE_IMAGE_PROTOCOL=kitty|sixel|blocks`.

### What the model sees

Every image the model receives passes through one compression path, sized to
what a local vision tower can actually digest:

- Attachments (your `@`-references and pasted pictures) are rescaled so the
  long side is 1024 px and saved as JPEG before they go into the message.
- When cucode reads an image during a task it sends a 512 px overview first;
  the model can then request a sharper look itself, by passing `crop` (source
  pixels) and `maxSide` (up to 1536) to `read_file`. Clicking `s` in a
  preview popup hands the model exactly that crop, so you can steer its
  attention to the part of the picture you are looking at.
- Encoded views are cached per file (path, mtime, size), so repeated turns
  and repeated zooms re-encode nothing.

Token accounting for context and compaction charges each attached image a
flat 1,024 tokens (`IMAGE_TOKEN_COST`): the number of tokens a picture costs
does not grow with its megapixels, because the pixels never reach the
conversation in full size anyway.

| Action | Result |
| ------ | ------ |
| Click the thumbnail | opens a larger centered preview popup |
| `+` / `-` in the popup | zoom in / out (re-reads the source region, so detail appears) |
| `s` in the popup | re-send the picture to the chat: the whole image on the first press, and on further presses exactly the zoomed region you are looking at (zoom percent and crop in the note, so the model can re-read it with `read_file` using the same `crop` / `maxSide`) |
| `↑` `↓` `←` `→` | pan around while zoomed |
| `0` | reset to fit |
| `o` | open the file in the OS default viewer (full resolution) |
| `ESC` / click | close the popup |

Zoom works by cropping the **source** to 1/zoom around the view center and
re-decoding that crop at the same display size (up to 32×), each cell now
shows fewer source pixels, which is what reveals detail. Even so, a terminal
shows only a few thousand pixels, so recognition of real photos usually
still wants the `o` escape hatch into the system viewer.

## The `@` match popup

Typing `@` opens a text-based popup in the terminal listing files that match the
partial path. Keep typing to narrow the list.

| Key | Action |
| --- | ------ |
| `↑` / `↓` | choose a match |
| `Enter` | insert the selected path and send the prompt |
| `Tab` | insert the selected path without sending |
| `Backspace` / `Delete` | update the query and the available matches |
| `ESC` | close the popup |

The file list is a workspace index built on first use and cached; `/reload`
rebuilds it.

## Collapsed tool boxes

Tool-call argument blobs, tool results, `read_file` results and `@` attachment
contents collapse into a **box capped at 10 rows high**: a header, at most eight
output rows and a footer hint. While the model is still writing a tool call,
the partial arguments already render in this collapsed box, so streamed JSON
never floods the chat. Only **while that stream is still generating**, an
overflowing box scrolls inside itself with an inline scrollbar on its right
edge (`█` thumb, `│` track): it auto-follows the newest rows, and a **mouse
wheel** notch over the box moves its visible window instead of scrolling the
transcript. Once the box is finished, it shows static first rows, draws no
inline scrollbar, and a wheel notch over it scrolls the transcript as usual.
Background shell results (`[shell N finished: …]`) also collapse into this
box when they land in the chat, including when injected at a step boundary
while the turn is still streaming/generating.
Click the box with the **left mouse button** to expand it, click again to
collapse. Expanded output is uncapped and wraps in full; the collapsed footer
reports `wheel scroll` (streaming only), `LMB expand`, and how many lines are
hidden.
