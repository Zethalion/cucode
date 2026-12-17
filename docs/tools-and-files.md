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
| `remember` | Save a fact, preference, or decision to the cross-session memory store |
| `recall` | Search the cross-session memory store |
| `skill` | Load one installed skill's full instructions by exact name |

There is no dedicated directory-listing tool: `glob` covers finding entries (a
pattern like `src/*`, with `path` to choose the folder), and `shell` with `ls -la`
or `Get-ChildItem` covers sizes and types. cucode used to ship a `list_dir` tool;
it duplicated `glob` and was dropped.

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

Paths outside the workspace are rejected unless `/outside allow` is set. The
memory tools are the exception: they address the sqlite store in `~/.cucode`, not
a workspace path.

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

## Collapsed file reads

`read_file` results and `@` attachment contents collapse into a box of up to 8
file lines. Click the box with the **left mouse button** to expand it, click
again to collapse. The collapsed footer reports how many lines are hidden.
