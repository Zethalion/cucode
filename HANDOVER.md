# cucode handover

This file is for an agent continuing work inside `C:\Apps\cucode` using the
`cucode` harness itself.

## Current state

- Repository: `C:\Apps\cucode`
- Latest commit: `8723623` — `Add @ file-match popup and action log`
- Working tree: clean
- Runtime: Bun `1.4.4`
- Default provider: `http://127.0.0.1:8080/v1`
- Default model: `deepseek-v4.1-flash-uncensored-gsq-rco-iq2_xxs`
- Default shell: Git Bash at `C:\Program Files\Git\bin\bash.exe`
- Input editing supports `←` / `→`, `Ctrl-←` / `Ctrl-→`, Backspace to delete
  left of the cursor, Delete to delete right of the cursor, and incremental
  screen updates to avoid flicker.
- Prompt history is recalled with `↑` / `↓` and can be edited then submitted as
  a new line.
- Transcript can be scrolled back with `PageUp` / `PageDown`; the status row
  shows the scroll offset.
- While a reply is streaming, Enter queues the current input instead of
  submitting it. Queued messages are sent after the current turn. `Ctrl-R` or
  `/queue recover` pulls the last queued message back into the edit box.
- `Tab` outside the config menu completes the current `/` command.
- Typing `@` opens a terminal file-match popup. `↑` / `↓` choose a match,
  `Enter` inserts and sends, `Tab` inserts without sending, `ESC` closes it, and
  Backspace/Delete update the query and match list.
- Sessions are snapshotted to `~/.cucode/sessions/<id>.json` and logged to
  `<id>.log`; `/sessions`, `/resume`, `/new`, `/save`, and `/session` manage them.
- An always-on action log is written to `~/.cucode/actions.log`; `/actions`
  shows, locates, or clears it.
- Debug-channel logging is available through `/debug` and writes to
  `~/.cucode/debug.log`; channels include `api`, `stream`, `tool`, `compaction`,
  `queue`, `turn`, and `config`.

Do not stop or restart the service on `127.0.0.1:8080`; it is the local model
provider.

## Run

From the repo:

```powershell
bun run start
```

Windows launcher:

```powershell
.\cucode.cmd
```

The launcher preserves the directory it is called from as the tool workspace.
It resolves `bun` from `PATH`, falling back to `%USERPROFILE%\.bun\bin\bun.exe`.

## Layout

```text
src/
  main.ts    TUI loop, slash commands, ESC config menu, turn loop, guards
  api.ts     SSE streaming client, retry handling, token estimates, DSML cleanup
  dsml.ts    DSML detection/stripping and DSML tool-call extraction
  tools.ts   tool schemas/execution, workspace confinement, output caps
  shell.ts   Git Bash / pwsh resolution, dangerous-command detection
  config.ts  config loading, env overrides, persistence
  redact.ts  API-key and bearer-token redaction
  debug.ts   debug-channel and action logging
  filematches.ts workspace file index and `@` matching
  session.ts  session snapshots, resume lookup, and per-session logs
  ui.ts      screen rendering, status row, wrapping, @ popup, hidden reasoning
tests/
  smoke.ts           live-provider smoke test
  tools-smoke.ts     tool smoke test
  tui-smoke.ts       mock-provider TUI integration test
  guard-smoke.ts     repeated-call guard smoke test
  confirm-smoke.ts   shell-confirmation smoke test
  reasoning-api.ts   reasoning streaming check
  reasoning-smoke.ts reasoning include/show checks
  at-smoke.ts        `@file` attachment smoke test
  input-smoke.ts     cursor-editing smoke test
  history-smoke.ts   prompt-history smoke test
  compact-smoke.ts   on-demand compaction smoke test
  auto-compact-smoke.ts automatic compaction smoke test
  compactcfg-smoke.ts `/compactcfg` smoke test
  config-screen-smoke.ts config-menu compaction-field test
  tab-smoke.ts       slash-command Tab completion test
  delete-smoke.ts    Delete-key smoke test
  queue-smoke.ts     message-queue steering smoke test
  queue-recover-smoke.ts queued-message recovery smoke test
  debug-smoke.ts     debug-channel smoke test
  actions-smoke.ts   action-log smoke test
  session-smoke.ts   session save/resume smoke test
  file-popup-smoke.ts `@` file-match popup smoke test
  dsml.test.ts       DSML unit tests
  api-dsml.test.ts   streaming DSML cleanup test
  api-retry.test.ts  retry test
```

## How a turn works

1. The user submits a prompt.
2. `@path` attachments are read synchronously and injected into the user message.
3. `runTurn` compacts context if needed, then calls `streamChat`.
4. Assistant content and tool calls are streamed.
5. Tool results are appended as `tool` messages.
6. The loop continues until the model returns no tool calls, or a guard stops it.

The model is asked to use tools, but it may also answer directly.

## Tools

- `read_file`
- `write_file`
- `edit_file`
- `list_dir`
- `glob`
- `grep`
- `shell`

Paths are confined to the workspace by default. Use `/outside allow` to permit
paths outside it.

## `@file` attachments

Examples:

```text
Explain @src/main.ts
Review @README.md and @package.json
Read @"my notes.md"
```

Typing `@` opens a text-based match popup inside the terminal. It lists workspace
files whose path or basename matches the partial query. `Backspace` and `Delete`
change the query and available matches; `↑` / `↓` choose a match. `Enter` inserts
the selected path and sends the prompt; `Tab` inserts it without sending; `ESC`
closes the popup. The file list is cached on first use.

The file is read like `read_file`, numbered, and bounded by
`maxToolOutputChars`. The content is injected into the user message and the
transcript shows `Attached @...`.

Unreadable files produce an `info` message and a “Could not read” block in the
prompt; they do not crash the turn.

## Sessions

Each launch creates a new session with a UUID and a default timestamp name.
Snapshots are written to `~/.cucode/sessions/<id>.json` and contain messages,
entries, history, queue, token usage, model, and provider. Each session also has
an action log at `~/.cucode/sessions/<id>.log`.

Commands:

```text
/sessions                 list saved sessions
/resume [id|name|last]    resume a session; default is the latest
/new [name]               start a new session
/save                     save the current session
/session                   show the current session
/session name <name>      rename the current session
/session log [n]          show the latest log lines
/session path             show snapshot and log paths
```

Resume refuses while a turn is streaming or compacting. It restores the saved
messages and transcript, then saves the session again.

## Config and guards

Saved to `~/.cucode/config.json`. Environment variables override it.

Important defaults:

| Setting | Default |
| --------- | ------- |
| `maxContext` | 262,144 |
| `reasoningInContext` | false |
| `showReasoning` | true |
| `shellMode` | auto |
| `allowOutsideWorkspace` | false |
| `maxSteps` | 12 |
| `maxToolCalls` | 24 |
| `maxRepeatedCalls` | 3 |
| `contextReserve` | 2048 |
| `maxToolOutputChars` | 6000 |
| `maxRetries` | 2 |
| `compactTriggerPercent` | 80 |
| `compactKeepTokens` | 8192 |
| `debugEnabled` | false |
| `debugChannels` | api, stream, tool, compaction, queue, turn |

Reasoning is displayed but excluded from future context by default. Use
`/reasoning include` to keep it in context and `/think hide` to hide it from the
transcript.

Automatic compaction runs when the context reaches the trigger percentage of
`maxContext`. It summarizes older turns and keeps the most recent
`compactKeepTokens`. `/compact` forces it immediately. These settings are in the
ESC config menu and can also be accessed with `/compactcfg show|trigger|keep|instr`.

Dangerous shell commands are confirmed even in `auto` mode. Commands containing
`allow-8080` or `OPENCODE_ALLOW_8080_KILL=1` bypass the prompt.

## Verification

```powershell
bun test
```

Currently: **8 pass, 0 fail**.

Smoke checks:

```powershell
bun run tests/tui-smoke.ts
bun run tests/tools-smoke.ts
bun run tests/guard-smoke.ts
bun run tests/confirm-smoke.ts
bun run tests/at-smoke.ts
bun run tests/reasoning-api.ts
bun run tests/compact-smoke.ts
bun run tests/auto-compact-smoke.ts
bun run tests/compactcfg-smoke.ts
bun run tests/config-screen-smoke.ts
bun run tests/tab-smoke.ts
bun run tests/delete-smoke.ts
bun run tests/queue-smoke.ts
bun run tests/queue-recover-smoke.ts
bun run tests/debug-smoke.ts
bun run tests/actions-smoke.ts
bun run tests/session-smoke.ts
bun run tests/file-popup-smoke.ts
```

The live smoke test needs the local provider:

```powershell
bun run tests/smoke.ts
```

## Known caveats

- `cucode.cmd` passes arguments through, but `src/main.ts` currently ignores
  `process.argv`; interaction is TUI-only.
- `bunx tsc --noEmit` currently fails because the `bun` type definitions are not
  installed as a dev dependency. Runtime tests work with Bun.
- Compaction uses a model-generated summary; if that call fails, it falls back to
  dropping the oldest turns.
- DSML tool parsing supports the common invoke/parameter shape and plain JSON
  inside invoke blocks, but not every possible provider tag variant.
- `@` parsing is word-boundary based; paths with spaces should be quoted.
- The queue is in-memory only; it is cleared by `/clear` and is not persisted.

## Suggested next work

- Add a typecheck script and `@types/bun` dev dependency.
- Add tests for quoted `@` paths, missing files, and outside-workspace rejection.
- Consider chunked summarization for very large contexts.
- Add command-line mode if non-interactive use is needed.
