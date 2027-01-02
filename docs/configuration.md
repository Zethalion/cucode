# Configuration

## The config menu

`ESC` (when idle), `/config`, or a click on the `cucode` wordmark at the top
left opens the config menu (click the wordmark again to close it): a centered
popup window, up to 100 columns wide. `Tab` / `↑` / `↓` move between fields.
Press `↑` on the first field to select the submenu name bar; while the name bar
is selected, `←` / `→` switch submenus and `↓` returns to the fields. `Enter`
saves, `ESC` discards. The box keeps the same height for every submenu, so
switching tabs never makes it jump; a
fixed hint strip above the bottom border explains the selected option in up
to four lines (a validation error temporarily replaces the hint, in red).

Boolean and choice settings are **clickable switches**, a `●`/`○` pill shows
the current state, and `Space` or a click on the row flips it (the change is
kept on `Enter`, like every other edit). The remaining fields are edited as
text. Bracketed paste and `Ctrl-V` insert clipboard text into these fields and
into the MCP and memory edit forms; pasted line breaks become spaces in the
single-line rows. Submenus and their fields:

- **Connection**: Provider URL, API key (optional), Model
- **Files**: Save location (`global` / `local`, the file your changes are
  written to, see [Global and project settings](#global-and-project-settings)),
  then three read-only rows naming the file that saves now, the global file and
  this folder's own file (and whether it exists)
- **Context**: Max context, System prompt (Space or a click opens a full
  edit window with the whole text pre-selected for copy/paste, see
  below), Reasoning in context (`include` / `exclude`),
  Shell mode (`auto` / `confirm`), Wide ambiguous (`on` / `off`),
  Diff layout (`merged` / `side-by-side`), Mouse capture (`on` / `off`),
  Extended session view (`on` / `off`); plugin-owned `Show thinking in chat`
  (`show` / `hide`, persona-chat only, hidden by default) appears here while
  that plugin is active
- **Memory**: Memory inject (`on` / `off`), Memory scope (`local` = this folder's
  own database at `<folder>/.cucode/memory.db`, the default; `global` = the shared
  store), Memory chars (injection budget),
  Records (`manage…` opens the memory manager popup, see docs/memory.md);
  plugin-owned `Chat memory` (`prompts` / `both` / `off`, persona-chat only)
  appears here while that plugin is active
- **Tools**: one switch row per built-in tool (`read_file`, `write_file`,
  `edit_file`, `glob`, `grep`, `shell`, `remember`, `recall`,
  `skill`, `ask_user`); `Space` or a click switches a tool off for every tab, see
  [Built-in tool switches](#built-in-tool-switches)
- **Skills**: Skills index (`on` / `off`), the two scan folders (read-only),
  and one row per installed skill cycling `enabled` / `dormant` / `disabled`
  (see docs/skills.md)
- **MCP**: one switch row per configured MCP tool server (Space toggles
  enabled/disabled; the hint shows transport, endpoint, live connection
  status and tool count). On the selected server: `a` add, `e` edit its
  JSON, `d` delete, `r` reconnect, `t` list its tools with a switch each.
  Enter saves, Esc discards. `/mcp` does the same from the prompt; see
  [MCP tool servers](mcp.md)
- **Plugins**: one `on` / `off` switch per built-in or discovered plugin plus
  read-only diagnostic rows when a plugin folder is malformed or failed to load.
  `Space` or a click toggles a plugin; `Enter` saves `pluginStates` and reloads
  the registry, removing the plugin's commands, tools, surfaces, hooks, prompt
  sections, status segments, config fields and compaction service (see
  [Plugins](plugins.md))
- **Debug**: Debug log (`on` / `off`), Debug chans (comma-separated list)
- **Agent**: Max steps, Max tool calls, Max repeat, Ctx reserve,
  Tool chars (max tool output), API retries, Top-k (`0` = omit, engine
  default applies), Min-p (`0` = omit), Show thinking
  (`show` / `hide`), Thinking level (`auto` / `none` / detected levels),
  Outside ws (files outside the workspace, `on` / `off`).
  Max steps and Max tool calls additionally offer **`unlimited`**: Space
  toggles the number against the word `unlimited` (saved as 0 = no cap at
  all), typing a digit sets a limit again; `/maxsteps unlimited` and
  `/maxtoolcalls unlimited` do the same from the command line.
- **About**: read-only Version, Build, GitHub and Updates rows.
- **Compaction**: plugin-owned submenu appended after the core tabs (only while
  `context-compaction` is active): Compact trigger percentage, Compact keep
  tokens, Compact instructions (Space or a click opens the full edit window
  described below), Show summary (`on` / `off`, puts the generated
  recap in the chat as a collapsible box after every compaction).

Plugin-owned config rows are appended to an existing core submenu when their
group matches one (persona-chat's rows land in Context and Memory); groups no
core tab owns, like Compaction, get a new submenu appended after the core tabs
(the last core tab is Agent). About is always the first core tab.

**Max context is detected from the provider.** At startup, and again
whenever the provider URL changes (`/url` or a saved menu edit), cucode
asks the server for the context window its model was actually loaded
with: local llama.cpp-style servers answer on `GET /props` (`n_ctx`,
`total_n_ctx`, …) or `GET /slots`. When an answer arrives it replaces
`maxContext` in the config file and prints `Context size detected from
provider: <n> tokens.`. Providers that expose nothing (hosted APIs
without `/props`, offline) leave the configured value untouched, and
`/maxctx <n>` still sets it by hand until the next probe.

**The model name is detected too.** The same startup/URL-change probe also
asks the provider which model it actually serves, `GET /v1/models` first
(its ids are exactly what the chat endpoint accepts), then llama.cpp's
`/props` (`model_alias`, `model_path`). When an answer arrives and the
configured model is still the built-in default (or empty), the default is
replaced with the detected model and `Model detected from provider: <name>.`
is printed; a model you picked by hand is never overwritten. `/model` with
no argument forces the same detection and adoption, and `/models` lists
every model id the provider exposes.

**Provider capacity is detected too.** The same probe reads how many
conversations the server can hold, as two separate numbers, because servers
publish two separate things: how many it **decodes at once** (a Strata engine
states `batch_slots` on `GET /metrics`; llama.cpp's `GET /slots` answers one
entry per slot; other servers state `n_parallel` or `slot_count` on `/props`)
and how many it **parks** between turns, whose cache comes back without a
re-read (`conversation_cache_slots` on `/metrics`). A loopback server that
declares only a single decode count is watched instead: short requests fired
together while the server's own busy-slot state is polled. Both numbers are
saved as `providerParallel` and `providerParked` — hand-settable, and never
guessed at for a hosted API — and the announcement says what may be delegated:
subagents are on when the server decodes **two or more at once**, and off at
one, whatever it parks. A parked cache saves the re-read this conversation
would pay afterwards; it does not make a place for a second conversation now.
The scan is the only authority: cucode reads what the running server declares
and what it admits to while requests are in flight — never a launch file, a
model card or an operator's intent, because a server can be started with one
setting and report another. Measured on this machine: with `--batch 2` the Qwen
serve says `total_slots: 1` on `/props` and `batch_slots: 2` on `/metrics` at
the same time — the engine's own field wins, and the log agreed ("batch windows
of up to 2 sequences"); without it, one decoder and four parked caches measured
as one slot shared in turn, so subagents stayed off. The Glimmer serve declares
neither number. See [Subagents](subagents.md).

**Wall-of-text rows open an edit window.** The System prompt and Compaction
instructions rows are not edited inline: Space or a click on the row opens a
full-screen editor over the menu (titled `system prompt` or `compaction
instructions`), with the **whole text pre-selected** so the first thing you
can do is copy it (`Ctrl-C` or a right-click) or paste a replacement over it.
Inside the window: typing, Backspace and Delete edit at the caret (replacing
the selection first if one is active), arrows / Home / End / Ctrl-Home /
Ctrl-End / PgUp / PgDn move, `Ctrl-A` selects everything, a mouse drag selects
(a plain click places the caret), `Ctrl-C` or a right-click copies the
selection (or the whole text when nothing is selected), bracketed `Ctrl-V`
pastes, `Enter` or `Ctrl-S` applies the text back to the menu row, and `Esc`
discards the window. The row keeps the applied text until `Enter` in the
menu saves it into `config.json`.

The core submenu **About** is read-only (no selection marker, typing does
nothing): it shows the package version, the git commit the source was
launched from, the project page (https://github.com/Zethalion/cucode), and
the release check, cucode asks GitHub for the latest release once at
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
re-reads it (plus the environment) while keeping the current session alive. A
hand edit or a `cucode web` save is picked up on its own within two seconds:
cucode watches the file, re-layers the settings and re-applies them to every tab
mid-session (no restart, nothing re-read from the provider).

## Global and project settings

There are two settings files, and both are always read:

| Layer | Path | Scope |
| ----- | ---- | ----- |
| global | `~/.cucode/config.json` (or `$CUCODE_HOME/.cucode/config.json`) | every folder on this machine |
| project | `<the folder you started cucode in>/.cucode/config.json` | that folder alone |

The project layer is applied **last**, so it wins for whatever keys it holds and
is a genuine override: a project file only needs the few settings that folder
cares about (a pinned model, the tools it does not want), and everything else
falls through to the global file. Commit `<folder>/.cucode/config.json` to a
repository and the project ships its own setup to everyone who opens it - the
file also holds `apiKey`, so a project on a hosted provider usually gitignores
it instead.

**Save location** in the config menu's **Files** tab (`global` / `local`)
chooses which of the two files a save writes; it does not change what is read,
and `/reload`, `/model` and the other commands that save follow the same choice.
`local` creates the folder's `.cucode/` directory on demand, and the save writes
a complete, hand-editable file there.

Because the project layer sits on top, a save to the **global** file cannot
outvote a key the project file already pins. When that happens the save says so:

```text
Config saved to C:\Users\you\.cucode\config.json
In this folder the project settings still decide: tool "grep" stays off; the
save location stays local. Edit D:\work\repo\.cucode\config.json to change that.
```

The `/status` command prints both paths and which one a save targets, and
`/tools` lists the built-ins with their on/off state. Deleting the project file
drops all of that folder's overrides at once (cucode never deletes it for you).

The startup config gate covers both layers: a project file that will not parse
stops cucode before anything connects, naming that file and the offending line,
exactly like a broken global file does.

## Built-in tool switches

The config menu's **Tools** tab holds one `on`/`off` row per built-in tool:
`read_file`, `write_file`, `edit_file`, `glob`, `grep`, `shell`,
`remember`, `recall`, `skill`, `ask_user`. Switching one off is enforced in three places, so
the model simply stops having the tool:

- it is left out of the `tools` array of every request (terminal and
  `cucode web` alike), so the model is never offered it;
- the system prompt gains a line naming what is unavailable this session, since
  the base prompt otherwise refers to tools by name (`glob`/`grep`, `edit_file`);
- `runTool` refuses a call that arrives anyway (a hallucinated name, or a turn
  built before the switch) and answers with a sentence instead of running it, so
  the round ends cleanly rather than as a crash.

A switch saved mid-session leaves the head system prompt untouched — the
provider's cached prefix survives — and the model learns of the change from a
system message appended at the end of the conversation instead. Settings that
rewrite the prompt's own text (base prompt, memory, skills, profile) still
rebuild the head, re-prefill and all; the tool line simply rides along with
whichever form the model reads last.

Switches are per-name (`toolStates` in the settings file: `"grep": false`, and
`"grep": true` to switch a globally disabled tool back on), they apply to every
tab in the session immediately on save, and they follow the
[save location](#global-and-project-settings) like every other setting. Tools
contributed by MCP servers are not on this tab; they have their own enabled
switch per server on the **MCP** tab.

For a single run without touching a settings file:

```sh
CUCODE_DISABLE_TOOLS=grep,shell cucode
```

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
| `providerProfiles` | Local, Custom and Other starter profiles |
| `activeProviderProfile` / `activeProviderServer` | empty (manual connection) |
| `maxContext` | 262,144 |
| `shell` | `bash` |
| `reasoningInContext` | true |
| `showReasoning` | false |
| `chatShowReasoning` | false |
| `thinkingLevel` | auto |
| `shellMode` | auto |
| `allowOutsideWorkspace` | false |
| `maxSteps` | 150 |
| `maxToolCalls` | 24 |
| `maxRepeatedCalls` | 3 |
| `contextReserve` | 2,048 |
| `maxToolOutputChars` | 6,000 |
| `maxRetries` | 2 |
| `compactTriggerPercent` | 80 (exact trigger percent; see [compaction trigger](context-and-compaction.md)) |
| `compactTriggerTokens` | 0 (> 0 pins an absolute token wall) |
| `compactKeepTokens` | 8,192 |
| `compactShowSummary` | true |
| `debugEnabled` | false |
| `debugChannels` | api, stream, tool, compaction, queue, turn |
| `memoryEnabled` | true |
| `memoryScope` | local |
| `memoryMaxChars` | 4,000 |
| `chatMemoryPolicy` | prompts |
| `ambiguousWide` | false |
| `diffMode` | `merged` |
| `extendedSessionView` | true (second Chat/Stats/shell-tab bar) |
| `mcpServers` | `[]` (see [MCP tool servers](mcp.md)) |
| `mcpToolStates` | `{}` (every MCP tool on; `mcp_<server>_<tool>` mapped to `false` switches that one off) |
| `pluginStates` | `{}` (every plugin starts enabled when no entry exists; an id mapped to `false` switches it off, see [Plugins](plugins.md)) |
| `toolStates` | `{}` (every built-in tool on; a name mapped to `false` switches it off, see [Built-in tool switches](#built-in-tool-switches)) |
| `settingsScope` | `global` (see [Global and project settings](#global-and-project-settings)) |
| `topK` / `minP` | 0 (omitted from the request; the engine default or its boot flags then apply) |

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
CUCODE_EXTENDED_SESSION_VIEW
CUCODE_SHELL_MODE
CUCODE_ALLOW_OUTSIDE_WORKSPACE
CUCODE_MAX_STEPS
CUCODE_MAX_TOOL_CALLS
CUCODE_MAX_REPEATED_CALLS
CUCODE_CONTEXT_RESERVE
CUCODE_MAX_TOOL_OUTPUT_CHARS
CUCODE_MAX_RETRIES
CUCODE_TOP_K
CUCODE_MIN_P
CUCODE_COMPACT_TRIGGER_PERCENT
CUCODE_COMPACT_TRIGGER_TOKENS
CUCODE_COMPACT_KEEP_TOKENS
CUCODE_COMPACT_INSTRUCTIONS
CUCODE_DEBUG
CUCODE_DEBUG_CHANNELS
CUCODE_MEMORY
CUCODE_SHOW_MEMORY_OPS
CUCODE_MEMORY_SCOPE
CUCODE_MEMORY_MAX_CHARS
CUCODE_MEMORY_DIR
CUCODE_MEMORY_DB
CUCODE_MEMORY_MD
CUCODE_SKILLS
CUCODE_PROJECT_DOCS
CUCODE_DISABLE_TOOLS
CUCODE_SETTINGS_SCOPE
```

Boolean variables accept `1|true|yes|include|on` and `0|false|no|exclude|off`.

`CUCODE_DISABLE_TOOLS` is a comma-separated list of built-in tool names to
switch off for this run only, without touching either settings file (see
[Built-in tool switches](#built-in-tool-switches)). `CUCODE_SETTINGS_SCOPE` is
`global` or `local` and overrides the save location for this run (see
[Global and project settings](#global-and-project-settings)).

## Provider profiles

Provider profiles are saved connection sets, separate from the model-family
tuning profiles below. A profile has a `local`, `custom`, or `other` kind and
can contain multiple servers; each server stores its URL, API key, and any
number of model ids. The Connection tab in the config menu offers **Provider
profile**, **Server**, and **Model** selectors. With a saved profile selected,
edits to the URL, API key, and model are written back to that server. Choosing
`manual` in Provider profile leaves the URL, API key, and model as ordinary
editable fields without changing the saved profile. A bare `/model` opens a
centered picker listing every saved server/model; it highlights the live model
(including a manual one), and Enter applies the selected connection.

Use `/provider` to create and edit the saved sets:

```text
/provider                         list profiles, servers, and models
/provider add work custom https://api.example.com/v1 model-a
                                  create a profile with one server and model
/provider server add work backup http://127.0.0.1:8080/v1 - model-b,model-c
                                  add another server; - means no API key
/provider model add work backup model-d
/provider use work backup model-c select a saved server and model
/provider use manual              keep the current connection, clear saved selection
/provider remove work             remove a profile
```

Ids are normalized to lowercase letters, digits, dots, dashes, and underscores.
Profile and server edits are saved through the same global/project settings
layers as the rest of the configuration. The active profile and server ids are
stored as `activeProviderProfile` and `activeProviderServer`; the live connection
still uses the existing `providerUrl`, `apiKey`, and `model` fields. Manual
`/url`, `/key`, and `/model` changes clear the saved selection.

## Model profiles

A profile is a bundle of measured sampling values, limits, and prompt guidance
for one local engine family. Profiles are **data, not code**: each is a JSON
file of its own, and the manager scans three folders, a later one replacing an
earlier one by `id`:

| Folder | Scope |
| ------ | ----- |
| `profiles/*.json` (the cucode folder) | shipped defaults for known engines |
| `~/.cucode/profiles/*.json` (`$CUCODE_HOME` aware) | this machine |
| `<this folder>/.cucode/profiles/*.json` | this workspace |

`/profile` lists what loaded, marks the active one, names the file each came
from, and reports any file that was skipped (bad JSON, no `patterns`, a knob of
the wrong type) instead of failing the start. `/profile reload` picks up
hand-edits without restarting the tab, and re-applies the active profile when
its file changed the knobs.

One profile per file:

```json
{
  "id": "glimmer-muse",
  "label": "Muse Glimmer 1.5 30B, local Strata serve (GSQ/RCO hybrid, 524k window)",
  "patterns": ["glimmer", "muse-glimmer"],
  "dsml": false,
  "reasoningField": "reasoning_content",
  "set": { "maxReasoningChars": 0, "compactTriggerTokens": 49152 },
  "addendum": "Model profile \"glimmer-muse\": ...",
  "notes": ["2026-12-24: what was measured, and why a knob sits where it does"]
}
```

- `patterns` are case-insensitive model-id substrings. The **longest** matching
  pattern wins across the whole set, so a family file and a checkpoint-specific
  file never fight over folder scan order.
- `set` carries the model-shaped config knobs: `temperature`, `topP`, `topK`,
  `minP`, `repeatPenalty`, `maxReasoningChars`, `compactTriggerPercent`,
  `compactTriggerTokens`, `compactKeepTokens`, `reasoningInContext`,
  `maxContext`, `contextReserve`, `maxSteps`, `maxToolCalls`,
  `maxToolOutputChars`. A name outside that list or a value of the wrong type
  is dropped and reported, never guessed at.
- `reasoningInContext` is the one knob that follows the connected model instead
  of staying a free setting. Replaying the reasoning channel is what lets a
  thinking engine reuse the KV checkpoint it parked at the end of its own
  reply, so it is on by default; the DS4 family is the one whose profiles pay
  for that replay, and it is the only one that turns it off. A profile that
  states the knob in `set` owns that answer, and a stale `false` left behind by
  a DS4 session is restored at startup or on a model change — the startup line
  names the change, and `/config thinking` still adjusts it by hand.
- `dsml`, `dsmlDialect`, `toolParser` and `reasoningField` name the wire
  dialects. All are opt-in: an unprofiled model gets no stream scraping at all.
- `addendum` is optional guidance appended to the system prompt while the profile is
  active. Logic-only profiles omit it and implement their behavior in cucode code;
  `notes` are provenance for people and are never sent to a provider.

The profile matching the configured model gets bound:

- at **startup**, before the first request, while no profile decision has
  been recorded (`modelProfileId` empty) - so card sampling is active from
  turn one even when the model id was set by hand or predates the profile;
- on **adopt**: when provider detection replaces the built-in default with
  the served model, or `/model <id>` sets one;
- on demand: `/profile <id>`.

Binding writes the profile's knobs once; afterwards the values are yours -
knob edits never re-apply the profile. `/profile none` records an explicit
opt-out (guidance off, knob values kept, auto-binding silent) until
`/profile auto` re-arms the open slot. `/profile` with no argument shows the
list and what is active: bound, armed (undecided), or opted out.

## Guardrails

| Setting | Default | Purpose |
| ------- | ------- | ------- |
| `/maxsteps` | 150 | Stop a turn after this many assistant steps (or `unlimited`) |
| `/maxtoolcalls` | 24 | Stop after this many tool calls (or `unlimited`) |
| `/maxrepeat` | 3 | Nudge the model after repeated identical tool calls |
| `/reserve` | 2048 | Headroom before context compaction |
| `/toolchars` | 6000 | Cap tool output characters |
| `/retries` | 2 | Retry HTTP 429/5xx provider responses |
| Compact trigger | 80 | Automatic compaction trigger, as a percentage of max context |
| Compact keep | 8192 | Tokens of recent conversation to keep after compaction |
| `/outside` | strict | Writes outside the workspace ask first (`allow` turns the boundary off; reads stay free) |
| `/shellmode` | auto | `confirm` asks before every shell command |
| Memory inject | on | Put cross-session memory into the system prompt |
| Memory scope | local | `local`: this folder's own database at `<folder>/.cucode/memory.db`. `global`: the shared store. Switching moves nothing; each store keeps its own facts |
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
asking.

A kill whose target cannot be resolved (a window-title filter, a bare
`pkill`) confirms, as does a name sweep that would reach a user-started
window: `taskkill /IM bun.exe` asks, the same command after the windows it
would hit are all cucode's own leftovers does not.
