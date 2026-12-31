# cucode

Pronounced **"see you code"**.

A small terminal coding agent written with **Bun** and **native TypeScript**,
with no runtime dependencies. It works with any OpenAI-compatible provider,
including a local llama.cpp-compatible server.

## Strong features

- **Terminal-native:** TUI first, with optional browser and editor integrations.
- **Code and chat are separate instances:** the mode is chosen at startup, and
  each surface keeps its own tabs, sessions and memory. Chat is a tool-free
  conversation with a persona that signs its replies with its own name and keeps
  its thinking to itself.
- **Persistent tabs, sessions, resume, and fork.**
- **Local or hosted models:** saved provider profiles and simple `/url` and `/model` changes.
- **Memory and skills:** facts persist between sessions in the store that fits
  the work (this folder, the shared global one, or a persona's own file); skill
  bodies load on demand.
- **Practical tools:** files, shell commands, MCP servers, `@` attachments, and workspace permissions.
- **Controlled context:** streaming, compaction, live token/context readouts, and background tasks.
- **Images:** terminal previews with zoom and model-ready compression.
- **Plain and inspectable:** plain-file config, append-only logs, and no runtime dependencies.

## Prerequisites

cucode runs on [Bun](https://bun.com). Install it from
<https://bun.com/docs/installation>; the quick path is:

```bash
curl -fsSL https://bun.com/install | bash        # macOS / Linux / WSL
```

```powershell
powershell -c "irm https://bun.com/install.ps1 | iex"   # Windows
```

Then check it with `bun --version`.

## Quick start

```bash
bun install          # optional; there are no runtime dependencies
bun run start        # or: bun run src/main.ts
bun run web          # or: cucode web: the same agent in a browser tab
bun run src/main.ts --help   # usage: --resume/-r, --version/-v, --help/-h
bun run src/main.ts "fix the build"   # seeds the input box; Enter sends it
```

On Windows there is also a launcher, `cucode.cmd`. It runs from the directory you
launch it in, so that directory becomes the tool workspace.

Type a prompt and press `Enter`. The model answers, calling tools when it needs
to. `ESC` opens the config menu, `/help` lists the commands, `PageUp` scrolls the
transcript, and `Ctrl-C` interrupts or quits.

## Documentation

Start with [Getting started](docs/getting-started.md), or browse the
[documentation index](docs/README.md).

- [Configuration](docs/configuration.md)
- [Sessions](docs/sessions.md)
- [Slash commands](docs/slash-commands.md)
- [Plugins](docs/plugins.md)
- [Pre-plugin migration plan](PREPLUGINMIGRATION.md)
- [Development](docs/development.md)

## Defaults at a glance

| Setting | Default |
| ------- | ------- |
| Provider URL | `http://127.0.0.1:8080/v1` |
| Model | the model exposed by your local llama.cpp-compatible server |
| Provider profiles | Local, Custom, and Other starter profiles; add servers/models with `/provider` |
| Max context | 262,144 tokens |
| Shell | `bash` (Git Bash) |
| Workspace boundary | strict (writes outside the launch folder ask; reads stay free) |
| Compaction trigger | 80% of max context, keeping 8,192 recent tokens |
| Cross-session memory | injected, 4,000-character budget |
| Skills | index injected (name + description only), bodies loaded on demand |
| Project files | `AGENTS.md` (rules) and `HANDOVER.md` (work file) in the workspace root ingested automatically |

Everything here is editable through the `ESC` config menu, slash commands, or
environment variables, see [Configuration](docs/configuration.md).

## Where things are stored

```text
~/.cucode/config.json          settings (machine-wide)
<folder>/.cucode/config.json    settings for one folder, read on top (optional)
~/.cucode/memory.db            cross-session memory (sqlite, source of truth)
~/.cucode/MEMORY.md            generated memory snapshot
~/.cucode/sessions/            session snapshots and per-session logs
~/.cucode/tabs.json            which tabs were open in which folder
~/.cucode/actions.log          global action log
~/.cucode/debug.log            debug channel log (opt-in)
~/.cucode/plugins/              global external plugin folders (plugin.json + entry)
<folder>/.cucode/plugins/       workspace external plugin folders
```

## Verify

```bash
bun test                       # unit tests
bun run typecheck              # TypeScript check
bun run tests/tui-smoke.ts     # mock-provider TUI integration check
```

The full list of smoke checks is in [Development](docs/development.md). The live
smoke test (`tests/smoke.ts`) needs the local provider running.

## Project status

cucode is a personal, evolving project. Bug reports, ideas, and side-by-side
comparisons are welcome at [GitHub issues](https://github.com/Zethalion/cucode/issues).
ke.ts`) needs the local provider running.

## Project status

cucode is a personal, evolving project. Bug reports, ideas, and side-by-side
comparisons are welcome at [GitHub issues](https://github.com/Zethalion/cucode/issues).

## License

This project is licensed under the [Apache License 2.0](LICENSE).
