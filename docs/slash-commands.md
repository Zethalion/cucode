# Slash commands

Commands start with `/`. `Tab` completes the current command outside the config
menu; `/help` prints the same summary in the terminal.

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

## Skills

```text
/skill:<name>      load a skill into the active conversation
```

After the colon, **Tab** completes and cycles discovered skill names. The loaded
body is included in the next model request; see [Skills](skills.md) for the
skill states and file layout.

## Provider and model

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

## Interface and shell

```text
/config            open the config menu (same as ESC)
/shell <bash|pwsh> set the tool shell
/shellmode auto|confirm  confirm every shell command (dangerous ones always confirm)
/mode [plan|build]  plan: read-only (no write_file/edit_file/shell); build: read-write (default); no argument shows the current mode
/think show|hide   show or hide reasoning in the transcript
/thinking [level]  show or set provider thinking level (auto, none, detected levels; numeric 1-100 when supported)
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
