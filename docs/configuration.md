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
- **Context**: Max context, Reasoning in context (`include` / `exclude`),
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
- **Debug**: Debug log (`on` / `off`), Debug chans (comma-separated list)
- **Agent**: Max steps, Max tool calls, Max repeat, Ctx reserve,
  Tool chars (max tool output), API retries, Show thinking
  (`show` / `hide`), Outside ws (files outside the workspace, `on` / `off`)

**Max context is detected from the provider.** At startup — and again
whenever the provider URL changes (`/url` or a saved menu edit) — cucode
asks the server for the context window its model was actually loaded
with: local llama.cpp-style servers answer on `GET /props` (`n_ctx`,
`total_n_ctx`, …) or `GET /slots`. When an answer arrives it replaces
`maxContext` in the config file and prints `Context size detected from
provider: <n> tokens.`. Providers that expose nothing (hosted APIs
without `/props`, offline) leave the configured value untouched, and
`/maxctx <n>` still sets it by hand until the next probe.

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
| `compactTriggerPercent` | 80 |
| `compactKeepTokens` | 8,192 |
| `compactShowSummary` | true |
| `debugEnabled` | false |
| `debugChannels` | api, stream, tool, compaction, queue, turn |
| `memoryEnabled` | true |
| `memoryMaxChars` | 4,000 |
| `ambiguousWide` | false |
| `diffMode` | `merged` |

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
paths, and kills aimed at cucode's own PID or the local inference server's
PID); everything else runs without asking.
