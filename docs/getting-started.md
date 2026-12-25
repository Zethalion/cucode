# Getting started

## What it is

cucode is a small terminal coding harness written with **Bun** and **native
TypeScript**, with no runtime dependencies. It talks to an OpenAI-compatible
chat API and gives the model three practical abilities:

- read files
- write files
- run commands with **Git Bash** or **pwsh**

## Requirements

- **Bun**, install it from <https://bun.com/docs/installation> (cucode is
  developed and tested on Bun `1.4.4`):

  ```bash
  curl -fsSL https://bun.com/install | bash        # macOS / Linux / WSL
  ```

  ```powershell
  powershell -c "irm https://bun.com/install.ps1 | iex"   # Windows
  ```

- A chat provider that streams SSE from `<provider-url>/v1/chat/completions`
- On Windows: Git Bash for the default `bash` tool, or pwsh if you switch the
  shell with `/shell pwsh`

## Run

```bash
bun install          # optional; there are no runtime dependencies
bun run start        # or: bun run src/main.ts
```

On Windows there is also a launcher:

```text
cucode.cmd
```

The launcher preserves the directory it is called from as the tool workspace, so
that directory becomes the workspace for every file and shell tool call. It
resolves `bun` from `PATH`, falling back to `%USERPROFILE%\.bun\bin\bun.exe`.

`bash` always resolves to the installed **Git Bash**, not WSL's
`C:\Windows\System32\bash.exe`.

## Provider and model defaults

| Setting | Default |
| ------- | ------- |
| Provider URL | `http://127.0.0.1:8080/v1` (a local llama.cpp-compatible server) |
| Model | the model exposed by that server (configurable) |
| API key | empty (not sent) |
| Shell | `bash` (Git Bash) |
| Max context | 262,144 tokens |

Change them with `/model`, `/url`, `/key`, `/shell`, `/maxctx`, the `ESC` config
menu, or environment variables, see [Configuration](configuration.md).

## The API endpoint

The client assumes an OpenAI-compatible endpoint:

```text
<provider-url>/v1/chat/completions
```

It streams SSE chunks and supports `content`, `reasoning_content`, `tool_calls`,
and `usage`. If the provider returns plain JSON instead, the client falls back to
a non-streaming parse.

## First session

At startup, choose **Code mode** or **Chat mode**. Code mode opens the coding
agent and restores the folder's saved tabs when available; Chat mode opens a
tool-free conversation.

Type a prompt and press `Enter`. The model answers, calls tools when it needs
to, and the transcript shows both. See [Sessions](sessions.md) for how to come
back to an earlier conversation and [Cross-session memory](memory.md) for what
survives between them.

## Where things are stored

Everything lives under `~/.cucode`:

```text
~/.cucode/config.json          settings
~/.cucode/memory.db            cross-session memory (sqlite, source of truth)
~/.cucode/MEMORY.md            generated memory snapshot
~/.cucode/sessions/<id>.json   session snapshots
~/.cucode/sessions/<id>.log    per-session action logs
~/.cucode/tabs.json            which tabs were open in which folder
~/.cucode/actions.log          global action log
~/.cucode/debug.log            debug channel log (opt-in)
```
