# Configuration

## The config menu

`ESC` (when idle), `/config`, or a click on the `cucode` wordmark at the top
left opens the config menu (click the wordmark again to close it): a centered
popup window, up to 100 columns wide. `Tab` / `↑` / `↓` move between fields,
`←` / `→` switch submenus, `Enter` saves, `ESC` discards. The box keeps the
same height for every submenu, so switching tabs never makes it jump; a
fixed hint strip above the bottom border explains the selected option in up
to four lines (a validation error temporarily replaces the hint, in red).

Boolean and choice settings are **clickable switches** — a `●`/`○` pill shows
the current state, and `Space` or a click on the row flips it (the change is
kept on `Enter`, like every other edit). The remaining fields are edited as
text. Submenus and their fields:

- **Connection**: Provider URL, API key (optional), Model
- **Context**: Max context, System prompt (Space or a click opens a full
  edit window with the whole text pre-selected for copy/paste — see
  below), Reasoning in context (`include` / `exclude`),
  Shell mode (`auto` / `confirm`), Wide ambiguous (`on` / `off`),
  Diff layout (`merged` / `side-by-side`), Mouse capture (`on` / `off`)
- **Compaction**: Compact trigger percentage, Compact keep tokens,
  Compact instructions, Show summary (`on` / `off` — puts the generated
  recap in the chat as a collapsible box after every compaction)
- **Memory**: Memory inject (`on` / `off`), Memory chars (injection budget),
  Records (`manage…` opens the memory manager popup — see docs/memory.md)
- **Skills**: Skills index (`on` / `off`), the two scan folders (read-only),
  and one row per installed skill cycling `enabled` / `dormant` / `disabled`
  (see docs/skills.md)
- **MCP**: one switch row per configured MCP tool server (Space toggles
  enabled/disabled; the hint shows transport, endpoint, live connection
  status and tool count). Add or remove connections with `/mcp` — see
  [MCP tool servers](mcp.md)
- **Debug**: Debug log (`on` / `off`), Debug chans (comma-separated list)
- **Agent**: Max steps, Max tool calls, Max repeat, Ctx reserve,
  Tool chars (max tool output), API retries, Show thinking
  (`show` / `hide`), Outside ws (files outside the workspace, `on` / `off`).
  Max steps and Max tool calls additionally offer **`unlimited`**: Space
  toggles the number against the word `unlimited` (saved as 0 = no cap at
  all), typing a digit sets a limit again; `/maxsteps unlimited` and
  `/maxtoolcalls unlimited` do the same from the command line.

**Max context is detected from the provider.** At startup — and again
whenever the provider URL changes (`/url` or a saved menu edit) — cucode
asks the server for the context window its model was actually loaded
with: local llama.cpp-style servers answer on `GET /props` (`n_ctx`,
`total_n_ctx`, …) or `GET /slots`. When an answer arrives it replaces
`maxContext` in the config file and prints `Context size detected from
provider: <n> tokens.`. Providers that expose nothing (hosted APIs
without `/props`, offline) leave the configured value untouched, and
`/maxctx <n>` still sets it by hand until the next probe.

**The model name is detected too.** The same startup/URL-change probe also
asks the provider which model it actually serves — `GET /v1/models` first
(its ids are exactly what the chat endpoint accepts), then llama.cpp's
`/props` (`model_alias`, `model_path`). When an answer arrives and the
configured model is still the built-in default (or empty), the default is
replaced with the detected model and `Model detected from provider: <name>.`
is printed; a model you picked by hand is never overwritten. `/model` with
no argument forces the same detection and adoption, and `/models` lists
every model id the provider exposes.

**The System prompt row opens an edit window.** The prompt is a wall of
text, so its menu row is not edited inline: Space or a click on the row
opens a full-screen editor over the menu, with the **whole text
pre-selected** so the first thing you can do is copy it (`Ctrl-C` or a
right-click) or paste a replacement over it. Inside the window: typing,
Backspace and Delete edit at the caret (replacing the selection first if
one is active), arrows / Home / End / Ctrl-Home / Ctrl-End / PgUp / PgDn
move, `Ctrl-A` selects everything, a mouse drag selects (a plain click
places the caret), `Ctrl-C` or a right-click copies the selection (or the
whole text when nothing is selected), bracketed `Ctrl-V` pastes, `Enter`
or `Ctrl-S` applies the text back to the menu row, and `Esc` discards the
window. The row keeps the applied text until `Enter` in the menu saves it
into `config.json`.

The last submenu, **About**, is read-only (no selection marker, typing does
nothing): it shows the package version, the git commit the source was
launched from, the project page (https://github.com/Zethalion/cucode), and
the release check — cucode asks GitHub for the latest release once at
startup and reports `up to date`, `NEW <tag>` when a newer release exists,
`no releases published yet` when the project has none, or `check failed`
when the request itself fails. A failed check is retried next time the menu
opens.

Values are validated on save: the provider URL and model must be non-empty, max
context and compact keep must be positive integers, the trigger must be 1–100,
memory chars must be a non-negative integer. A rejected save shows the reason and
keeps the menu open.

## The settings file

Settings are saved to:

```text
~/.cucode/config.json
```

Every `/` command that changes a setting writes the file immediately. `/reload`
re-reads it (plus the environment) while keeping the current session alive.

The tool shell (`bash` / `pwsh`) can also be switched from the status bar:
click the `bash (git)` / `pwsh` segment to open a small centered picker, choose
with `↑`/`↓` or `1`/`2`, apply with `Enter` (or click the option), dismiss with
`Esc` or a click outside. The choice is saved to `config.json` at once.

## Defaults

| Setting | Default |
| ------- | ------- |
| `providerUrl` | `http://127.0.0.1:8080/v1` |
| `model` | `deepseek-v4.1-flash-uncensored-gsq-rco-iq2_xxs` |
| `apiKey` | empty |
| `maxContext` | 262,144 |
| `shell` | `bash` |
| `reasoningInContext` | false |
| `showReasoning` | true |
| `shellMode` | auto |
| `allowOutsideWorkspace` | false |
| `maxSteps` | 12 |
| `maxToolCalls` | 24 |
| `maxRepeatedCalls` | 3 |
| `contextReserve` | 2,048 |
| `maxToolOutputChars` | 6,000 |
| `maxRetries` | 2 |
| `compactTriggerPercent` | 80 (floor; see [compaction trigger](context-and-compaction.md)) |
| `compactTriggerTokens` | 0 (> 0 pins an absolute token wall) |
| `compactKeepTokens` | 8,192 |
| `compactShowSummary` | true |
| `debugEnabled` | false |
| `debugChannels` | api, stream, tool, compaction, queue, turn |
| `memoryEnabled` | true |
| `memoryMaxChars` | 4,000 |
| `ambiguousWide` | false |
| `diffMode` | `merged` |
| `mcpServers` | `[]` (see [MCP tool servers](mcp.md)) |

## Environment overrides

Environment variables win over the saved file.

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
CUCODE_AMBIGUOUS_WIDE
CUCODE_DIFF_MODE
CUCODE_SHELL_MODE
CUCODE_ALLOW_OUTSIDE_WORKSPACE
CUCODE_MAX_STEPS
CUCODE_MAX_TOOL_CALLS
CUCODE_MAX_REPEATED_CALLS
CUCODE_CONTEXT_RESERVE
CUCODE_MAX_TOOL_OUTPUT_CHARS
CUCODE_MAX_RETRIES
CUCODE_COMPACT_TRIGGER_PERCENT
CUCODE_COMPACT_TRIGGER_TOKENS
CUCODE_COMPACT_KEEP_TOKENS
CUCODE_COMPACT_INSTRUCTIONS
CUCODE_DEBUG
CUCODE_DEBUG_CHANNELS
CUCODE_MEMORY
CUCODE_MEMORY_MAX_CHARS
CUCODE_MEMORY_DIR
CUCODE_MEMORY_DB
CUCODE_MEMORY_MD
CUCODE_SKILLS
```

Boolean variables accept `1|true|yes|include|on` and `0|false|no|exclude|off`.

## Guardrails

| Setting | Default | Purpose |
| ------- | ------- | ------- |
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
| Memory inject | on | Put cross-session memory into the system prompt |
| Memory chars | 4000 | Character budget for the injected memory block |
| Skills index | on | Put the compact skill index into the system prompt |

`/guard` prints the current values. In `auto` mode only destructive commands
confirm (format, shutdown, `git reset --hard`, recursive deletes of non-temp
paths, and kills that can reach cucode). Every instance registers itself under
`~/.cucode/pids/` at startup, together with the processes it started and its
ancestor chain, and the gate reads that plus the live process table to sort a
kill into three cases:

- **cucode's own processes** - a registered instance, the local inference
  server, or (for a tree kill `/T`) anything above cucode in the process tree -
  confirm.
- **processes cucode started** - a shell job, a build child, or a leftover
  smoke-test window below one - runs without asking, even though the target is
  itself a cucode process.
- **anybody else's process** - runs without asking.

A kill whose target cannot be resolved (a window-title filter, a bare
`pkill`) confirms, as does a name sweep that would reach a user-started
window: `taskkill /IM bun.exe` asks, the same command after the windows it
would hit are all cucode's own leftovers does not.
