# Slash commands

Commands start with `/`. Typing `/` opens a command picker above the input box;
keep typing to narrow it, use `↑` / `↓` to browse, and press `Enter` to run the
highlighted command. `Tab` inserts a command without running it and repeated
Tabs cycle the matches; `Esc` closes the picker. `Tab` also completes the
current command outside the config menu, and `/help` prints the same summary in
the terminal.

## Session and conversation

```text
/help              show help
/quit, /exit       quit
/clear             reset the conversation
/save              save the current session
/sessions          list saved sessions
/resume [id|name|last]  resume a saved session (default last)
/new [name]        start a new session
/session [show|name <name>|log [n]|path]  inspect the current session
```

## Chat mode and personas

```text
/chat              enter tool-free chat mode; the persona chooser asks who answers
/code              back to the coding agent
/persona           open the persona chooser (the same window a click on the
                   status row's CHAT <persona> segment opens)
/persona list      list personas with their archetype and folder
/persona <name>    talk as that persona from here on
/persona new <name>  create one: an archetype, then its SOUL.md prompt, then
                   where its memory lives (local file in this folder, or global)
/persona memory <local|global>  move the active persona between its own database
                   in this folder and the shared store
/nick:<name>       the same chooser in one keystroke; a new name starts the wizard
/soul <text>       rewrite the active persona's SOUL.md (chat mode)
/system <text>     in chat mode, the same as /soul
/think show|hide   show or hide the thinking channel for the surface you are in
```

Chat mode runs a documented subset of commands (`/help` lists it); anything the
coding agent needs says so rather than half-running. Chat never opens on its own
terms: every choice of it — at startup or `/chat` mid-session — puts the persona
chooser in front of you, with the persona answering now highlighted so Enter
alone keeps it. The answer signs its replies with that name.

Code and chat are separate instances, not two settings on one conversation. The
mode is chosen at startup, each surface keeps its own tab strip, its own session
list and its own memory stores, and `/chat` or `/code` swaps the whole instance
rather than carrying a transcript across. See
[Getting started](getting-started.md) for the walkthrough and
[Sessions](sessions.md) for how the strips are stored.

## Skills

```text
/skill:<name>      load a skill into the active conversation
```

After the colon, **Tab** completes and cycles discovered skill names. The loaded
body is included in the next model request; see [Skills](skills.md) for the
skill states and file layout.

## Provider and model

The `provider-profiles` built-in plugin owns these commands and the model picker;
disabling it removes the commands, Connection rows, and picker overlay.

```text
/model [name]      open a picker of saved providers and models; with a name,
                   set that model directly. A bare /model also probes the
                   provider and adopts a served id. The picker highlights the
                   current model; ↑↓ or the wheel selects, Enter applies, Esc closes
/models            list the models the provider exposes
/profile [id|none|auto|reload]  list the model-family profile files and the active one; bind
                                <id>; "none" opts out of auto-binding (values
                                kept); "auto" re-arms; "reload" re-scans the
                                profiles folders after hand-edits
/provider [list]   list saved provider profiles, servers, and models
/provider use <profile> [server] [model]
                   apply a saved provider connection; "manual" clears the selection
/provider add <id> <local|custom|other> [url] [model]
                   create a provider profile
/provider server add <profile> <server> <url> [apiKey|-] [model,model]
                   add a server to a profile
/provider server remove <profile> <server>
/provider model add <profile> <server> <model>
/provider model remove <profile> <server> <model>
/provider remove <profile>
                   remove a saved provider profile
/url <url>         set the provider base URL (manual connection)
/key <key|clear>   set or clear the API key
/system <text>     set the system prompt
/reload            reload config and settings from disk/environment (session kept alive)
```

## MCP tool servers

The `mcp-client` built-in plugin owns these commands, the MCP menu contribution,
and connection startup/reload cleanup.

```text
/mcp                       list connections: transport, endpoint, status, tool count
/mcp add <name> stdio <command> [args...]
                           spawn an MCP server and connect
/mcp add <name> http <url> connect to an HTTP(S) MCP endpoint
/mcp remove <name>         drop the connection and its config entry
/mcp on|off <name>         enable/disable without deleting
/mcp reconnect [name]      retry a failed connection (one or all)
/mcp tools <name>          the tools it offered, and each one's on/off switch
/mcp tool <name> <tool> on|off
                           switch one tool off while the server stays connected
```

Connected servers contribute their tools to the model as `mcp_<name>_<tool>`.
The `ESC` config menu's MCP tab adds, edits, deletes and reconnects servers,
and lists each server's tools with a switch of their own.
See [MCP tool servers](mcp.md).

## Plugins

```text
/plugins                   list installed plugins: id, name, version, source and active state
/plugins reload            re-read manifests/states, removing disabled plugins and re-importing external entries
/plugins enable <id>       set pluginStates[id] = true, save, reload plugins
/plugins disable <id>      set pluginStates[id] = false, save, reload plugins; removes everything the plugin added
```

Tab completes the subcommands and installed plugin ids. The typeahead popup also
shows matching `/plugins enable <id>` and `/plugins disable <id>` arguments.

Plugin switches are saved in `config.json` as `pluginStates`; the config menu's
Plugins tab has a switch row per plugin plus read-only problem diagnostics. The
built-in `persona-chat` plugin owns chat mode, `context-compaction` owns
compaction, `skills` owns skill commands, `provider-profiles` owns provider
and model commands, `debug-log` owns debug/action commands, `updates` owns
release checks, `subagents` owns worker tools, `mcp-client` owns MCP
connections, `memory` owns cross-session memory commands and contributions, and
`stats-view` owns the Stats command and session view, and `undo-picker` owns the
undo command and history overlay, and `speed-status` owns the speed worker,
inline status segment, Show thinking row, and `media-render` owns terminal
image previews and the Image vision row, and `web-server` owns the web protocol
transport, `acp-server` owns the ACP stdio protocol, and `provider-capability`
owns provider context, thinking, and batch capability probes; disabling a plugin
removes its contributions. See
[Plugins](plugins.md).

## Interface and shell

```text
/config            open the config menu (same as ESC)
/shell <bash|pwsh> set the tool shell
/shellmode auto|confirm  confirm every shell command (dangerous ones always confirm)
/mode [plan|build]  plan: read-only (no write_file/edit_file/shell); build: read-write (default); no argument shows the current mode
/think show|hide   show or hide reasoning in the transcript, for the surface you
                   are in: code mode moves `showReasoning`, chat mode moves
                   `chatShowReasoning` (hidden by default, see
                   [Chat mode and personas](#chat-mode-and-personas))
/thinking [level]  show or set provider thinking level (auto, none, detected levels; numeric 1-100 when supported). Detected levels come from the serve's chat template: an `efforts` mapping, or the Qwen 3.8 mods list (`reason_mods`, with the template's own `default_effort` reported as the engine default). The status-bar think picker shows nine rows at a time and scrolls with ↑↓ when a serve states more.
/nick <name|reset>  display name for your messages in the chat (default "user"; shown in a fixed 8-cell column)
/reasoning include|exclude  include or exclude reasoning in context
/outside [status|strict|allow|forget]  writes outside the workspace ask first; show, change or forget that
```

## Guards and context

```text
/maxctx <n>        set the maximum context size
/maxsteps <n|unlimited>  max assistant steps per turn (unlimited = no cap)
/maxtoolcalls <n|unlimited>  max tool calls per turn (unlimited = no cap)
/maxrepeat <n>     max repeated identical tool calls before a nudge
/reserve <n>       context reserve tokens
/toolchars <n>     max tool output characters
/retries <n>       provider retry count
/guard             show guard settings
/compact           compact the conversation now
/compactcfg [show|trigger <percent>|keep <tokens>|instr <text>|summary on|off]
                   show or set compaction settings directly
/undo [n]          roll the conversation back n prompt turns: the transcript and
                   model context rewind past that prompt, and the prompt itself
                   lands in the input box ready to edit and resend. Without n a
                   big history picker opens instead: ↑↓ (or the wheel) select a
                   prompt, Enter rewinds the chat to it, f forks instead, a click
                   picks and rewinds, Esc closes. Forking branches the chat: a new
                   tab gets the conversation up to that point with the prompt in
                   its input box, and the original conversation stays untouched.
/jump              open a picker of the session's user messages; Enter or a click
                   scrolls the transcript to the selected message without rewinding
```

## Memory

```text
/memory [list|show|add|note|set|pin|unpin|del|search|stats|path|export|on|off|limit]
                   cross-session memory (sqlite store + generated MEMORY.md)
/memory local|global  coding memory store: this folder's db (default), or the
                   shared global one. Nothing moves; each store keeps its facts
```

See [Cross-session memory](memory.md) for the full subcommand list.

## Queue, logs, and status

```text
/queue [recover|clear]  show, recover, or clear queued messages
/actions [show|path|clear]  show, locate, or clear the action log
/debug [show|on|off|channels <list>|channel <name> on|off|clear]  debug channel logging
/status            show current settings
/tools             list the built-in tools with their on/off state
```

## Argument rules

- Numeric arguments are validated: `/maxctx`, `/maxsteps`, `/maxtoolcalls`,
  `/maxrepeat`, `/reserve`, `/toolchars`, `/retries`, `/compactcfg trigger` and
  friends reject non-positive or non-integer input and leave the old value in
  place.
- `/compactcfg trigger` must be 1–100.
- `/key clear` empties the key; `/memory set <id> field=value` accepts only the
  documented fields.
- Settings that are changed by a command are written to the settings file at
  once, so they survive a restart: the machine-wide `~/.cucode/config.json` by
  default, or this folder's `.cucode/config.json` when the config menu's
  **Files → Save location** row is set to `local`
  ([Global and project settings](configuration.md#global-and-project-settings)).
