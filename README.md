# cucode

A small terminal coding harness written with **Bun** and **native TypeScript**,
with no runtime dependencies.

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

## Quick start

```bash
bun install          # optional; there are no runtime dependencies
bun run start        # or: bun run src/main.ts
bun run src/main.ts --help   # usage: --resume/-r, --version/-v, --help/-h
bun run src/main.ts "fix the build"   # seeds the input box; Enter sends it
```

On Windows there is also a launcher, `cucode.cmd`. It runs from the directory you
launch it in, so that directory becomes the tool workspace.

Type a prompt and press `Enter`. The model answers, calling tools when it needs
to. `ESC` opens the config menu, `/help` lists the commands, `PageUp` scrolls the
transcript, and `Ctrl-C` interrupts or quits.

## What it can do

| Feature | Chapter |
| ------- | ------- |
| Multi-line input, editing, history, Tab completion | [Keys and input](docs/keys-and-input.md) |
| Transcript scrolling, right-edge scrollbar, message queue, Markdown rendering | [Transcript and scrolling](docs/transcript.md) |
| Every `/` command | [Slash commands](docs/slash-commands.md) |
| Save, list, and resume conversations | [Sessions](docs/sessions.md) |
| Facts that survive between sessions (sqlite + generated `MEMORY.md`) | [Cross-session memory](docs/memory.md) |
| On-demand instruction packs: compact three-state index, bodies loaded only when needed | [Skills](docs/skills.md) |
| File and shell tools, `@` attachments and the match popup | [Tools and files](docs/tools-and-files.md) |
| Config menu, `config.json`, environment overrides, guardrails | [Configuration](docs/configuration.md) |
| Turn loop, reasoning policy, compaction, DSML leak guard | [Context and compaction](docs/context-and-compaction.md) |
| Action log and debug channels | [Logging](docs/logging.md) |
| Source layout, tests, caveats | [Development](docs/development.md) |

All documentation chapters live in [`docs/`](docs/README.md).

## Defaults at a glance

| Setting | Default |
| ------- | ------- |
| Provider URL | `http://127.0.0.1:8080/v1` |
| Model | `deepseek-v4.1-flash-uncensored-gsq-rco-iq2_xxs` |
| Max context | 262,144 tokens |
| Shell | `bash` (Git Bash) |
| Workspace confinement | strict (paths outside are rejected) |
| Compaction trigger | 80% of max context, keeping 8,192 recent tokens |
| Cross-session memory | injected, 4,000-character budget |
| Skills | index injected (name + description only), bodies loaded on demand |

Everything here is editable through the `ESC` config menu, slash commands, or
environment variables — see [Configuration](docs/configuration.md).

## Where things are stored

```text
~/.cucode/config.json          settings
~/.cucode/memory.db            cross-session memory (sqlite, source of truth)
~/.cucode/MEMORY.md            generated memory snapshot
~/.cucode/sessions/            session snapshots and per-session logs
~/.cucode/actions.log          global action log
~/.cucode/debug.log            debug channel log (opt-in)
```

## Verify

```bash
bun test                       # unit tests
bun run tests/tui-smoke.ts     # mock-provider TUI integration check
```

The full list of smoke checks is in [Development](docs/development.md). The live
smoke test (`tests/smoke.ts`) needs the local provider running.
