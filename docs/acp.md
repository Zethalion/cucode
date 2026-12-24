# Agent Client Protocol (ACP)

cucode can act as an **ACP agent** for editors and other ACP-compatible hosts.
Start it with:

```text
cucode acp
```

The editor launches this process and speaks **newline-delimited JSON-RPC 2.0**
over stdin/stdout. ACP requires every stdout line to be a valid protocol
message, so cucode does not draw the TUI, print status frames, or write logs to
stdout in this mode. Diagnostics go to stderr.

## Supported baseline

- `initialize` negotiates ACP protocol version 1 and advertises cucode's
  capabilities.
- `session/new` creates a persisted conversation in the supplied absolute
  `cwd`.
- `session/load` restores a saved conversation and replays its visible history.
- `session/resume` restores a conversation without replaying history.
- `session/prompt` accepts ACP text, resource, resource-link, and image content
  blocks, streams agent messages and reasoning, executes tools, and returns a
  stop reason.
- `session/cancel` aborts the active prompt and pending permission requests.
- `session/close` closes the active session and its MCP connections.

ACP `session/update` notifications carry `agent_message_chunk`,
`agent_thought_chunk`, `tool_call`, and `tool_call_update` updates. Sensitive
operations can use `session/request_permission`; the host answers with the
usual selected or cancelled outcome.

## MCP servers

ACP stdio and HTTP MCP server entries are accepted on session creation/loading.
They use the same MCP client and tool routing as the terminal and config-menu
connections. ACP stdio entries may provide `env`; the session's `cwd` is used as
the child working directory. SSE MCP transport is not advertised yet.

If `mcpServers` is omitted, cucode uses its configured `mcpServers`. An explicit
empty array disables MCP servers for that session.

## Example exchange

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1}}
{"jsonrpc":"2.0","id":2,"method":"session/new","params":{"cwd":"/work/project","mcpServers":[]}}
{"jsonrpc":"2.0","id":3,"method":"session/prompt","params":{"sessionId":"SESSION_ID","prompt":[{"type":"text","text":"Inspect this project"}]}}
```

The prompt response has a `stopReason` such as `end_turn`, `max_tokens`,
`max_turn_requests`, or `cancelled`. Session history is saved in cucode's normal
session store, so it can also be resumed from the TUI.

See the [ACP specification](https://agentclientprotocol.com/) for the complete
protocol and optional capabilities.
