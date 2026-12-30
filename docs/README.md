# cucode documentation

Reference chapters for cucode. The [main README](../README.md) has the quick
start and feature overview. Start with [Getting started](getting-started.md).

| Chapter | What it covers |
| ------- | -------------- |
| [Getting started](getting-started.md) | Requirements, running cucode, the Windows launcher, provider and model defaults |
| [Web UI](web.md) | Running the same agent in a browser tab, `cucode web`, live two-way config sync |
| [Agent Client Protocol](acp.md) | Headless ACP stdio agent mode for editors, sessions, streaming, tools and cancellation |
| [Keys and input](keys-and-input.md) | Keyboard map, the multi-line input box, prompt history, Tab completion |
| [Transcript and scrolling](transcript.md) | Scrolling, the scrollbar, message queue, status row, Markdown rendering, collapsed file reads |
| [Slash commands](slash-commands.md) | Every `/` command with its arguments |
| [Sessions](sessions.md) | Session snapshots, per-session logs, resume and rename |
| [Subagents](subagents.md) | Parallel subagent execution and task limits |
| [Cross-session memory](memory.md) | The sqlite memory store, the generated `MEMORY.md`, prompt injection, the CLI |
| [Memory design](memory-design.md) | Memory schema, retrieval, injection, and storage design |
| [Skills](skills.md) | On-demand instruction packs: the three-state index, folders, file format, the `skill` tool |
| [Project instruction files](project-docs.md) | Automatic `AGENTS.md` (rules) and `HANDOVER.md` (work file) ingestion, head vs tail routing, subagent rules |
| [MCP tool servers](mcp.md) | Connecting external MCP servers over stdio or HTTP(S), `/mcp`, the MCP menu tab |
| [Plugins](plugins.md) | Built-in and external plugins: discovery folders, manifests, contributions, hooks, `/plugins`, plugin state and the config menu Plugins tab |
| [Tools and files](tools-and-files.md) | Tool schemas, the workspace boundary and its permission prompt, `@` file attachments and the match popup |
| [Configuration](configuration.md) | Config menu, `config.json`, environment overrides, guardrail defaults |
| [Context and compaction](context-and-compaction.md) | How a turn runs, reasoning policy, automatic compaction, the DSML leak guard |
| [Logging](logging.md) | The always-on action log and the debug channels |
| [Development](development.md) | Source layout, tests, smoke checks, known caveats |
