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

At startup, choose **Code mode** or **Chat mode**, and that choice is the kind
of instance you are in: each surface keeps its own tabs, its own sessions and its
own memory, and a chat window never shows a coding transcript. Choosing a mode
loads the tabs this folder had open in it, so the previous conversation of that
kind comes back exactly as you left it; a mode this folder has never run opens
one fresh tab.

Chat mode asks one question more, inside the same window: **who answers**. Pick a
saved persona with `↑↓` or a click, or type a new name and press `Enter` to
create one in three steps (an archetype, then the `SOUL.md` prompt that makes
that persona a person rather than a template, then **where its memory lives**:
a private database in this folder named after the persona, or the shared global
store file; a global persona still keeps its own persona namespace inside that
store). Nothing is chosen behind your back: the window keeps the wordmark and the
panel throughout, so it stays one decision instead of several screens.

A persona's answer arrives under the persona's name, not under `cucode`, and its
thinking stays off the screen: chat is a conversation, and a `think ›` block
above every reply hands the AI mask straight back. `/think show` while in chat
brings it back if you are the kind of person who wants to see it.

Type a prompt and press `Enter`. The model answers, calls tools when it needs
to, and the transcript shows both. See [Sessions](sessions.md) for how to come
back to an earlier conversation and [Cross-session memory](memory.md) for what
survives between them.

## Where things are stored

Everything lives under `~/.cucode`:

```text
~/.cucode/config.json          settings
~/.cucode/memory.db            the global memory store (sqlite, source of truth)
~/.cucode/MEMORY.md            generated memory snapshot
~/.cucode/sessions/<id>.json   session snapshots
~/.cucode/sessions/<id>.log    per-session action logs
~/.cucode/tabs.json            open tabs, per folder and per surface (code, chat)
~/.cucode/personas/<name>/     profile.json (archetype, memory scope) + SOUL.md
~/.cucode/actions.log          global action log
~/.cucode/debug.log            debug channel log (opt-in)

<folder>/.cucode/memory.db           this folder's coding memory (the default store)
<folder>/.cucode/memory/<persona>.db a persona that keeps its memory local
<folder>/.cucode/profiles/*.json     this folder's own model profiles
```
