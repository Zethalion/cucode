# Development

## Source layout

```text
src/
  main.ts        terminal loop, config menu, slash commands, agent turn loop, guards
  api.ts         streaming chat client, retries, token estimation, DSML cleanup
  dsml.ts        detector/stripper and tool-call extraction for DSML tags
  tools.ts       tool schemas and execution, workspace confinement, output caps
  shell.ts       Git Bash / pwsh resolution, dangerous-command detection
  config.ts      config loading, env overrides, persistence
  memory.ts      cross-session memory: sqlite store, generated MEMORY.md,
                 injection block, and a standalone CLI
  redact.ts      API-key and bearer-token redaction
  debug.ts       debug-channel and action logging
  filematches.ts workspace file index and `@` matching
  session.ts     session snapshots, resume lookup, and per-session logs
  keys.ts        key decoding, including Home/End and mouse-wheel events
  ui.ts          screen rendering, status row, ANSI-aware wrapping, markdown
                 styling, scrolling, scrollbar, input box, @ popup, file boxes
                 (rowUpdate() writes a row: position, erase, content)
```

## Tests

Unit tests run with Bun's test runner:

```bash
bun test
```

Feature seams are unit-tested where they can be kept pure: `src/undo.ts`
pairs prompt turns from the transcript and from the wire history for
`/undo`, `renderUndoPopup` is a pure renderer (`undo.test.ts`,
`undo-picker.test.ts`), provider behaviour is tested at the fetch level
(`api-finish-reason.test.ts`), and config curves like the compaction
trigger or the transcript clock stamps live in plain unit files.

Smoke checks drive the real TUI against a mock provider and print `--- checks ---`
with one line per assertion:

```bash
bun run tests/tui-smoke.ts
bun run tests/tools-smoke.ts
bun run tests/guard-smoke.ts
bun run tests/confirm-smoke.ts
bun run tests/at-smoke.ts
bun run tests/reasoning-api.ts
bun run tests/reasoning-smoke.ts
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
bun run tests/memory-smoke.ts
bun run tests/file-popup-smoke.ts
bun run tests/file-read-collapse-smoke.ts
bun run tests/input-box-smoke.ts
bun run tests/input-smoke.ts
bun run tests/history-smoke.ts
bun run tests/reload-smoke.ts
bun run tests/scroll-smoke.ts
bun run tests/esc-interrupt-smoke.ts
bun run tests/tabs-restore-smoke.ts
bun run tests/tool-live-smoke.ts
bun run tests/menu-extras-smoke.ts
bun run tests/parallel-tools-smoke.ts
```

The live smoke test needs the local provider running:

```bash
bun run tests/smoke.ts
```

## Test conventions

- Smoke tests spawn `src/main.ts` with `USERPROFILE` pointed at a temp directory
  so sessions, config, and logs stay isolated, and set `CUCODE_*` variables to
  point at a mock provider.
- Anything with a file or database path is overridable through the environment
  (`CUCODE_MEMORY_DB`, `CUCODE_MEMORY_MD`) so tests can use a throwaway store.
  A store opened during a test must be closed before its temp directory is
  deleted, or Windows fails with `EBUSY`.
- The captured terminal output is the emulator's re-render, not the app's raw
  bytes, so assertions target rendered text (status row content, wrapped runs)
  rather than the exact escape sequences the app emitted.

## Known caveats

- `cucode.cmd` passes arguments through, but `src/main.ts` ignores
  `process.argv`; interaction is TUI-only.
- `bunx tsc --noEmit` fails because the `bun` type definitions are not installed
  as a dev dependency. Runtime tests work with Bun.
- Compaction uses a model-generated summary; if that call fails it falls back to
  dropping the oldest turns.
- DSML tool parsing supports the common invoke/parameter shape and plain JSON
  inside invoke blocks, but not every possible provider tag variant.
- `@` parsing is word-boundary based; paths with spaces should be quoted.
- The message queue is not processed until the current turn ends; `/clear` drops
  it, and it is saved and restored with the session snapshot.
- Memory search is a `LIKE` substring match, not semantic ranking.

## Contributor notes

Development is driven from the repository root with the harness itself. A
`HANDOVER.md` note (current state, how a turn works, verification commands,
suggested next steps) is kept there for whoever picks the work up, but it is a
local working file: it is git-ignored and is not part of the project. Treat these
chapters as the durable documentation.
