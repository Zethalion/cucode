# cucode

A small terminal coding harness written with **Bun** and **native TypeScript**.

It talks to an OpenAI-compatible chat API (default: a local llama.cpp server at
`http://127.0.0.1:8080/v1`) and gives the model three practical abilities:

- read files
- write files
- run commands with **Git Bash** or **pwsh**

The model name is configurable. The default is the local model exposed by the
provider on this machine:

```text
deepseek-v4.1-flash-uncensored-gsq-rco-iq2_xxs
```

## Run

```bash
bun install          # optional; there are no runtime dependencies
bun run start       # or: bun run src/main.ts
```

On Windows there is also a launcher:

```text
cucode.cmd
```

It runs from the directory in which you launch it, so that directory becomes the
tool workspace. The `bash` tool always resolves to the installed **Git Bash**, not
WSL's `C:\Windows\System32\bash.exe`.

## Keys

| Key       | Action |
| --------- | ------ |
| `Enter`   | send the current prompt; in the `@` popup, insert the selected file and send |
| `Shift+Enter` | insert a newline into the input without submitting |
| `ESC`     | close the `@` popup; otherwise open / close the config menu |
| `PageUp` / `PageDown` | scroll the transcript back / forward |
| `Home` / `End` | jump to the top / bottom of the transcript |
| Mouse wheel | scroll the transcript up / down |
| `Ctrl-R` | recover the last queued message into the input line |
| `Ctrl-C`  | interrupt a streaming reply; quit when idle |
| `Ctrl-D`  | quit |
| `←` / `→` | move the input cursor |
| `Ctrl-←` / `Ctrl-→` | jump to the previous / next word |
| `Backspace` | delete the character before the cursor and update `@` matches |
| `Delete` | delete the character after the cursor and update `@` matches |
| `↑` / `↓` | in the `@` popup: choose a file; otherwise recall prompt history |
| `Tab` | in the `@` popup: insert the selected file; otherwise complete `/` commands or move between config fields |
| `Enter`   | save the config menu |
| Left mouse click | expand or collapse a collapsed file-read box |

The input area is a borderless multi-line box with a dark gray background and
bright white foreground. Long prompts wrap across the box, newlines are
preserved, and the cursor remains visible.

Outside the config menu, `↑` / `↓` navigate the history of submitted
prompts: `↑` recalls the previous line and `↓` recalls the next. `↓` from the
newest history position returns to a blank new prompt. Recalled history lines can
be edited and submitted as new input.

Outside the config menu, pressing `Tab` completes the current `/` command. Type a
prefix such as `/comp` and press `Tab` to expand it to the first matching command;
repeated `Tab` advances through matching command names where applicable.

## Queue and scrolling

While a reply is streaming, pressing `Enter` queues the prompt instead of sending
it. Queued messages are sent after the current turn finishes. The status row shows
the pending queue count.

```text
/queue            show queued messages
/queue recover    move the last queued message into the input line
/queue clear      clear the queue
```

`Ctrl-R` also recovers the last queued message. `PageUp` / `PageDown`, `Home` /
`End`, and the mouse wheel scroll the transcript, and the status row shows the
scroll offset when it is not at the bottom.

## Sessions and session logs

Each launch starts a new session. Session snapshots are saved to:

```text
~/.cucode/sessions/<id>.json
```

Each session also gets an action log:

```text
~/.cucode/sessions/<id>.log
```

A snapshot includes messages, transcript entries, prompt history, queue, token
usage, model, and provider metadata. Session logs record prompts, attachments,
tool activity, compaction, queue events, and saves.

Use:

```text
/sessions                 list saved sessions
/resume [id|name|last]    resume a session; default is the latest
/new [name]               start a new session
/save                     save the current session
/session                   show the current session
/session name <name>      rename the current session
/session log [n]          show the latest n log lines
/session path             show snapshot and log paths
```

## Action log

Actions are always recorded to:

```text
~/.cucode/actions.log
```

It records prompts, file attachments, selected `@` files, tool calls and results,
compaction, queue activity, and turn errors. Use:

```text
/actions          show the latest entries
/actions path     show the log path
/actions clear    clear the action log
```

## Debug channels

Debug events are written to:

```text
~/.cucode/debug.log
```

Channels are:

```text
api        request/response metadata
stream     streaming events
tool       tool calls, results, and cancellations
compaction compaction triggers and summaries
queue      queued/recovered/processed prompts
turn       turn start and errors
config     debug-setting changes
```

Enable debugging and choose channels with:

```text
/debug on
/debug channels api,tool,queue
/debug channel tool off
/debug show
/debug clear
```

Environment overrides:

```text
CUCODE_DEBUG=1
CUCODE_DEBUG_CHANNELS=api,tool,queue
```

## Attaching files with `@`

Prefix a path in the prompt to attach that file automatically:

```text
Explain @src/main.ts
Review @README.md and @package.json
Read @"my notes.md"
```

Typing `@` opens a text-based popup in the terminal listing files that match the
partial path. Keep typing to narrow the list. `Backspace` and `Delete` update the
query and the available matches; `↑` / `↓` move through the matches. `Enter`
inserts the selected path and sends the prompt; `Tab` inserts it without sending.
`ESC` closes the popup.

The file is read like the `read_file` tool, numbered and bounded by the tool
output limit. Paths outside the workspace are rejected unless `/outside allow`
is set.

## Collapsed file reads

`read_file` results and `@` attachment contents are shown as a collapsed box of
up to 8 file lines. Click the box with the **left mouse button** to expand it;
click again to collapse it. The collapsed footer shows how many lines are hidden.

## Slash commands

Commands start with `/`:

```text
/help              show help
/quit, /exit       quit
/clear             reset the conversation
/config            open the config menu (same as ESC)
/reload            reload config and settings from disk/environment (session kept alive)
/model <name>      set the model
/url <url>         set the provider base URL
/key <key|clear>   set or clear the API key
/shell <bash|pwsh> set the tool shell
/maxctx <n>        set the maximum context size
/reasoning include|exclude  include or exclude reasoning in context
/think show|hide    show or hide reasoning in the transcript
/shellmode auto|confirm  confirm every shell command (dangerous ones always confirm)
/maxsteps <n>      max assistant steps per turn
/maxtoolcalls <n>  max tool calls per turn
/maxrepeat <n>     max repeated identical tool calls
/reserve <n>       context reserve tokens
/toolchars <n>     max tool output characters
/outside strict|allow  allow or reject paths outside the workspace
/retries <n>       provider retry count
/compact           compact the conversation now
/compactcfg [show|trigger <percent>|keep <tokens>|instr <text>]
                    show or set compaction settings directly
/queue [recover|clear]  show, recover, or clear queued messages
/sessions           list saved sessions
/resume [id|name|last]  resume a saved session
/new [name]         start a new session
/save               save the current session
/session [show|name <name>|log [n]|path]  inspect the current session
/actions [show|path|clear]  show, locate, or clear the action log
/debug [show|on|off|channels <list>|channel <name> on|off|clear]  debug channel logging
/guard             show guard settings
/system <text>     set the system prompt
/status            show current settings
/tools             list available tools
```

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

## Configuration

The config menu lets you edit:

- Provider URL
- API key (optional)
- Model
- Max context
- Reasoning in context (`include` / `exclude`)
- Shell mode (`auto` / `confirm`)
- Compact trigger percentage
- Compact keep tokens
- Compact instructions

All other guard settings are available through `/guard` and the slash commands.
Settings are saved to:

```text
~/.cucode/config.json
```

Environment variables override the saved file:

```text
CUCODE_PROVIDER_URL
CUCODE_API_KEY
CUCODE_MODEL
CUCODE_MAX_CONTEXT
CUCODE_SHELL
CUCODE_GIT_BASH
CUCODE_PWSH
CUCODE_REASONING_IN_CONTEXT
CUCODE_SHOW_REASONING
CUCODE_SHELL_MODE
CUCODE_ALLOW_OUTSIDE_WORKSPACE
CUCODE_MAX_STEPS
CUCODE_MAX_TOOL_CALLS
CUCODE_MAX_REPEATED_CALLS
CUCODE_CONTEXT_RESERVE
CUCODE_MAX_TOOL_OUTPUT_CHARS
CUCODE_MAX_RETRIES
CUCODE_COMPACT_TRIGGER_PERCENT
CUCODE_COMPACT_KEEP_TOKENS
CUCODE_COMPACT_INSTRUCTIONS
CUCODE_DEBUG
CUCODE_DEBUG_CHANNELS
```

## Tools

| Tool        | Description |
| ---------- | ----------- |
| `read_file` | Read a text file with numbered lines |
| `write_file` | Write a full file, creating parent directories |
| `edit_file` | Replace an exact snippet without rewriting the whole file |
| `list_dir`  | List files and folders |
| `glob`      | Find files matching a glob pattern |
| `grep`      | Search file contents with a regular expression |
| `shell`     | Run a command through Git Bash or pwsh |

Tool calls run in the current workspace. Paths outside the workspace are rejected
unless `/outside allow` is set. The harness sends tool results back as `tool`
messages and loops until the model returns a normal answer. Output is capped, and
the turn stops on repeated calls or too many steps/tool calls.

## Project layout

```text
src/
  main.ts    terminal loop, config menu, slash commands, agent turn loop, guards
  api.ts     streaming chat client, retries, token estimation, DSML cleanup
  dsml.ts    detector/stripper and tool-call extraction for <|DSML|> tags
  tools.ts   tool schemas and execution, workspace confinement, output caps
  shell.ts   Git Bash / pwsh resolution, dangerous-command detection
  config.ts  config loading, env overrides, persistence
  redact.ts  API-key and bearer-token redaction
  debug.ts   debug-channel and action logging
  filematches.ts workspace file index and `@` matching
  session.ts  session snapshots, resume lookup, and per-session logs
  ui.ts      screen rendering, status row, scrolling, queue count, input box, @ popup, file-read boxes, hidden reasoning
tests/
  smoke.ts         live provider smoke test
  tools-smoke.ts   tool smoke test
  tui-smoke.ts     mock-provider TUI integration test
  guard-smoke.ts   repeated-call guard smoke test
  confirm-smoke.ts shell confirmation smoke test
  reasoning-api.ts reasoning streaming check
  reasoning-smoke.ts reasoning include/show checks
  compact-smoke.ts   on-demand compaction smoke test
  auto-compact-smoke.ts automatic compaction smoke test
  compactcfg-smoke.ts `/compactcfg` smoke test
  config-screen-smoke.ts config-menu compaction-field test
  tab-smoke.ts      slash-command Tab completion test
  delete-smoke.ts   Delete-key smoke test
  queue-smoke.ts     message-queue smoke test
  queue-recover-smoke.ts queued-message recovery smoke test
  debug-smoke.ts     debug-channel smoke test
  actions-smoke.ts   action-log smoke test
  session-smoke.ts   session save/resume smoke test
  file-popup-smoke.ts @ file-match popup smoke test
  file-read-collapse-smoke.ts collapsed file-read box and LMB toggle smoke test
  input-box-smoke.ts multi-line input box smoke test
  dsml.test.ts     DSML detector/stripper and extraction unit tests
  api-dsml.test.ts streaming API DSML cleanup test
  api-retry.test.ts provider retry test
```

## Reasoning policy

Reasoning is shown while the model streams, but by default it is **not** included
in the context sent back to the provider. Use:

```text
/reasoning include   # keep reasoning in future context
/reasoning exclude   # omit reasoning from context (default)
/think show          # display reasoning in the transcript (default)
/think hide          # hide reasoning entries
```

## Guardrails

| Setting | Default | Purpose |
| --------- | ------- | ------- |
| `/maxsteps` | 12 | Stop a turn after this many assistant steps |
| `/maxtoolcalls` | 24 | Stop after this many tool calls |
| `/maxrepeat` | 3 | Stop repeated identical tool calls |
| `/reserve` | 2048 | Headroom before context compaction |
| `/toolchars` | 6000 | Cap tool output characters |
| `/retries` | 2 | Retry HTTP 429/5xx provider responses |
| Compact trigger | 80 | Automatic compaction trigger, as a percentage of max context |
| Compact keep | 8192 | Tokens of recent conversation to keep after compaction |
| `/outside` | strict | Reject paths outside the workspace |
| `/shellmode` | auto | `confirm` asks before every shell command |

Dangerous shell commands are always confirmed, even in `auto` mode. Commands
containing `allow-8080` or `OPENCODE_ALLOW_8080_KILL=1` bypass that prompt.

## Compaction

When the conversation reaches the trigger percentage of `maxContext`, cucode
summarizes the older turns and keeps the most recent `compactKeepTokens` tokens.
The summary is added as a system message so the model keeps the current direction,
decisions, file paths, commands, and important facts.

Use `/compact` to compact immediately. The compaction settings are edited in the
ESC config menu, and `/compactcfg` accesses them directly:

```text
/compactcfg show
/compactcfg trigger 80
/compactcfg keep 8192
/compactcfg instr "Keep the current task direction, decisions, file paths, commands, and important facts."
```

If summarization fails, compaction falls back to dropping the oldest turns.

## DSML leak guard

Model output can contain leaked DeepSeek delimiter fragments such as:

```text
<|DSML|>
< | DSML | >
<|DSML|function_calls>
</|DSML|invoke>
```

`src/dsml.ts` detects and strips these variants, including fullwidth bars
(`<｜DSML｜>`). The API sanitizes `content`, `reasoning_content`, and tool
arguments before they are sent back to the model, and the UI also strips them
during rendering. If any tags are detected, cucode logs the count.

## Notes

The API client assumes an OpenAI-compatible endpoint:

```text
<provider-url>/v1/chat/completions
```

It streams SSE chunks and supports `content`, `reasoning_content`, `tool_calls`,
and `usage`. If the provider returns plain JSON instead, the client falls back to
a non-streaming parse.
