# MCP tool servers

cucode is an **MCP (Model Context Protocol) client**: it can connect to
external tool servers and their tools join the model's tool list
automatically, named `mcp_<server>_<tool>`. Two transports are supported.

## Transports

- **stdio** — cucode spawns the server as a subprocess and speaks
  newline-delimited JSON-RPC over its stdin/stdout. The command runs with
  the same workspace as the file tools.
- **http(s)** — the streamable HTTP transport: every JSON-RPC message is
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
```

Or from the `ESC` config menu's **MCP** tab: one switch row per connection
(Space toggles enabled/disabled, the hint line shows transport, endpoint,
live status and tool count). Enter saves; newly enabled servers connect
right away, disabled ones are dropped.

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

`headers` is only editable here (not through `/mcp add`); everything else
round-trips between the file, the menu and the commands.

## Lifecycle

- At startup every **enabled** server connects in the background: the
  handshake (`initialize` → `tools/list`) never blocks the UI, and the
  tools appear in the model's list the moment the connection lands. A
  failure shows as `failed` with the error in `/mcp` and the menu hint —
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
  (no shell in between), so on Windows name the real executable —
  `npx.cmd`, not `npx`.
- The handshake speaks protocol revision `2025-03-26`; servers answer with
  their own supported version.
