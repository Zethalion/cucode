# MCP tool servers

cucode is an **MCP (Model Context Protocol) client**: it can connect to
external tool servers and their tools join the model's tool list
automatically, named `mcp_<server>_<tool>`. Two transports are supported.

## Transports

- **stdio**, cucode spawns the server as a subprocess and speaks
  newline-delimited JSON-RPC over its stdin/stdout. The command runs with
  the same workspace as the file tools.
- **http(s)**, the streamable HTTP transport: every JSON-RPC message is
  POSTed to the endpoint, which answers with a JSON body or an SSE stream;
  a `Mcp-Session-Id` handed out by `initialize` is echoed back on later
  requests. Extra request headers (auth tokens) live in `config.json`
  (see below).

## Adding connections

From the command line:

```text
/mcp                                   list connections with status and tool counts
/mcp add <name> stdio <command> [args...]   spawn a server and connect
/mcp add <name> http <url>                  connect to an HTTP(S) endpoint
/mcp remove <name>                    drop the connection and the config entry
/mcp on|off <name>                    enable/disable without deleting
/mcp reconnect [name]                 retry a failed connection (or all)
/mcp tools <name>                     the tools it offered, and each one's switch
/mcp tool <name> <tool> on|off        switch one tool, leaving the server connected
```

The **MCP** tab of the `ESC` config menu manages the same list without
leaving the popup. One row per connection, with the transport, endpoint,
live status and tool count in the hint strip:

| key | on the selected server |
|---|---|
| `Space` | switch the whole connection on/off |
| `a` | add a server (opens a JSON entry to fill in) |
| `e` | edit that server's JSON in the same window |
| `d` | delete it: entry, connection and its tool switches |
| `r` | reconnect — what a failed server needs after you fixed its command |
| `t` | list its tools, each with its own `Space` switch |
| `Enter` | save every switch on the tab to the settings file |
| `Esc` | close and discard what is unsaved |

Add and edit open the same window the system prompt uses: one JSON object,
validated before it lands (`name`, `transport` of `stdio`/`http`, a
`command` for stdio, a `url` for http, no name already taken). A rejected
entry keeps the window open with its text — a typo in a name should not
cost you the typing. `headers` for an http server is edited in that JSON.

Connections persist in `~/.cucode/config.json` under `mcpServers`:

```json
"mcpServers": [
  { "name": "files", "transport": "stdio", "command": "npx",
    "args": ["-y", "@modelcontextprotocol/server-filesystem", "C:\\data"],
    "enabled": true },
  { "name": "search", "transport": "http", "url": "https://example.com/mcp",
    "headers": { "authorization": "Bearer ..." }, "enabled": true }
]
```

`headers` is easiest in that JSON editor (the menu's `e`); everything else
round-trips between the file, the menu and the commands.

## Per-tool switches

A server that offers twelve tools rarely has twelve you want, and closing
the whole connection to silence one is the wrong trade. So each tool has its
own switch, under `t` on the MCP tab or with `/mcp tool <name> <tool>
on|off`. Switched-off tools are not offered to the model at all, and a call
that arrives anyway — from an older conversation, or a model that guesses
the name — is answered in words rather than executed:

```text
Tool "mcp_files_write_file" is switched off in cucode's settings (config menu, MCP tab, the server's tools), so it is unavailable this session. Work without it, or ask the user to enable it.
```

The switches live in `config.json` under `mcpToolStates`, keyed by the
prefixed name the model sees; a missing entry means **on**, so a server that
gains tools keeps working without a settings edit:

```json
"mcpToolStates": { "mcp_files_write_file": false }
```

Deleting a server clears its switches. Turning a whole connection off leaves
them alone — the point is to silence one tool, not to forget you set it.

## Lifecycle

- At startup every **enabled** server connects in the background: the
  handshake (`initialize` → `tools/list`) never blocks the UI, and the
  tools appear in the model's list the moment the connection lands. A
  failure shows as `failed` with the error in `/mcp` and the menu hint,
  `/mcp reconnect <name>` retries.
- `/tools` lists built-ins and MCP tools alike.
- A tool call to an `mcp_...` name routes over that server's transport;
  text results come back to the model as-is, `isError` results are
  prefixed `MCP tool error:`, and images/resources are summarized in text.
- Closing a connection (switch off, `/mcp remove`, quit) kills the stdio
  child process and fails any calls still in flight.

## Notes

- Tool names are sanitized to the provider-safe charset and capped at 64
  characters; two servers may therefore collide only if their sanitized
  `server+tool` names match.
- A stdio server is an arbitrary program: adding one is like adding a
  shell alias, it runs with your user's rights. It is spawned directly
  (no shell in between), so on Windows name the real executable,
  `npx.cmd`, not `npx`.
- The handshake speaks protocol revision `2025-03-26`; servers answer with
  their own supported version.
