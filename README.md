# cucode

Pronounced **"see you code"**.

A small terminal coding harness written with **Bun** and **native TypeScript**,
with no runtime dependencies.

It talks to an OpenAI-compatible chat API and gives the model three practical
abilities:

- read files
- write files
- run commands with **Git Bash** or **pwsh**

And it **learns while you use it**: cucode remembers facts, preferences and
decisions between sessions, so every session starts already knowing your
project, your setup and the way you like things done, and that knowledge
grows the more you work with it. See
[Cross-session memory](docs/memory.md) and [Skills](docs/skills.md).

Out of the box cucode is configured to use a **local running
llama.cpp-compatible server** (`http://127.0.0.1:8080/v1`) and the model that
server exposes. Any OpenAI-compatible provider works too, point cucode at it
and name its model with `/url`, `/model`, the `ESC` config menu, or environment
variables.

## Why cucode exists

Most AI coding tools assume a browser, a cloud model, a large IDE, or all
three. cucode started because the tools available at the time, useful ones
like Pi and OpenCode, kept leaving out the same tradeoffs: less overhead,
more control, easier customization, and a workflow that feels natural in a
terminal.

Instead of patching around those frustrations, a small prototype grew, the
first commit landed in December 2026, into the terminal-native coding
environment described in this README: chat, sessions, shell integration, tool
execution, image support, memory, skills, and local OpenAI-compatible model
servers in one plain process.

TypeScript was chosen deliberately. The goal was not maximum runtime
performance but rapid iteration: changing agent behavior, adding tools, and
refactoring features quickly as new ideas emerge.

## Design philosophy

Many AI projects solve problems by adding layers, more frameworks, more
abstractions, more services, more caches. cucode tries the opposite approach.
Its guiding principles:

- **Local-first**, designed around local and self-hosted models.
- **Terminal-native**, works naturally over SSH, tmux, WSL, and remote machines.
- **Resource-conscious**, bounded memory usage, streaming everywhere, minimal background overhead.
- **Model-agnostic**, any OpenAI-compatible endpoint or llama.cpp-style server.
- **Graceful degradation**, features keep working when providers lack native capabilities.
- **Dependency-light and easy to modify**, plain files, append-only logs, explicit state, few dependencies.

When possible it favors streaming over buffering, lazy loading over
preloading, plain files over databases, simple queues over orchestration
systems, and predictable behavior over complex automation. The aim is not to
compete with full IDEs, but to provide a capable coding environment that
stays fast, transparent, and comfortable to use from a terminal.

## Project status

cucode is primarily a personal project that grew over time through
experiments with local models, agent workflows, and terminal interfaces. If
some parts feel unusually simple, that is often intentional, the project
values maintainability and predictability over feature count. It is still
evolving, and its purpose remains the same: a practical coding assistant that
works well with local models, stays lightweight, and is easy to understand
and modify.

Contributions, ideas, bug reports, and discussion are welcome, see the
[GitHub issues](https://github.com/Zethalion/cucode/issues).

## How it runs

- **Very little RAM in a session**: one Bun process, zero runtime dependencies,
  and a renderer that rewrites only the rows that actually changed, an idle
  session costs a fraction of what the browser-based harnesses burn.
- **Built for faster agentic coding tasks**: short tool rounds, live tok/s and
  context readouts, up to 16 parallel background tasks at once (every tool
  call shares one budget - shells stack in a queue beyond it while inference
  keeps running), and compaction that keeps the working set small, so turns
  end sooner and the next one starts immediately.
- **Steers the model to act and think efficiently**, likely more so than most
  other coding harnesses: tight tool contracts, a DSML leak guard, guardrails
  against repeated calls, and prompts tuned for local models all push the agent
  toward fewer, better steps instead of thrashing.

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

## What it can do

| Feature | Chapter |
| ------- | ------- |
| Multi-line input, editing, history, Tab completion | [Keys and input](docs/keys-and-input.md) |
| Transcript scrolling, right-edge scrollbar, speaker clocks, input-box scroll track, message queue, Markdown rendering | [Transcript and scrolling](docs/transcript.md) |
| Every `/` command | [Slash commands](docs/slash-commands.md) |
| Save, list, resume, and fork conversations (the /undo history picker) | [Sessions](docs/sessions.md) |
| Facts that survive between sessions (sqlite + generated `MEMORY.md`) | [Cross-session memory](docs/memory.md) |
| On-demand instruction packs: compact three-state index, bodies loaded only when needed | [Skills](docs/skills.md) |
| External tool servers over MCP (stdio or HTTP/HTTPS), managed with `/mcp` or the config menu | [MCP tool servers](docs/mcp.md) |
| File and shell tools, `@` attachments and the match popup | [Tools and files](docs/tools-and-files.md) |
| Pictures shown in the terminal (kitty, Sixel or truecolor half-blocks) with zoom and click-to-recheck, and on-the-fly image compression on the way to the model | [Tools and files](docs/tools-and-files.md) |
| TUI plus a browser app on your own machine: `cucode web`, live two-way config sync | [Web UI](docs/web.md) |
| Editor integration through the Agent Client Protocol: `cucode acp` over stdio | [Agent Client Protocol](docs/acp.md) |
| Config menu, `config.json`, environment overrides, guardrails | [Configuration](docs/configuration.md) |
| Turn loop, reasoning policy, compaction, DSML leak guard | [Context and compaction](docs/context-and-compaction.md) |
| Action log and debug channels | [Logging](docs/logging.md) |
| Source layout, tests, caveats | [Development](docs/development.md) |

All documentation chapters live in [`docs/`](docs/README.md).

## Defaults at a glance

| Setting | Default |
| ------- | ------- |
| Provider URL | `http://127.0.0.1:8080/v1` |
| Model | the model exposed by your local llama.cpp-compatible server |
| Max context | 262,144 tokens |
| Shell | `bash` (Git Bash) |
| Workspace boundary | strict (writes outside the launch folder ask; reads stay free) |
| Compaction trigger | 80% of max context, keeping 8,192 recent tokens |
| Cross-session memory | injected, 4,000-character budget |
| Skills | index injected (name + description only), bodies loaded on demand |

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
```

## Verify

```bash
bun test                       # unit tests
bun run tests/tui-smoke.ts     # mock-provider TUI integration check
```

The full list of smoke checks is in [Development](docs/development.md). The live
smoke test (`tests/smoke.ts`) needs the local provider running.

## How does it compare? Tell us

Real setups are the best benchmark. If you run cucode alongside other coding
harnesses, open a
[GitHub issue](https://github.com/Zethalion/cucode/issues) with your
side-by-side report, please include:

- **Hardware** you ran on (CPU, RAM, GPU/VRAM if any)
- **OS** and terminal
- **Engine / provider(s)** (e.g. llama.cpp, vLLM, hosted API) and **model(s)**
  with quantization/context settings
- What you observed: speed, token use, RAM, and how the agent behaved

Comparison reports from cucode users are what will make these claims
meaningful, every data point helps.
