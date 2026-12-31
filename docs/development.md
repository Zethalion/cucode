# Development

## Source layout

Start with `src/main.ts` for startup and terminal lifecycle, `src/turn.ts` for
prompt turns, `src/sessions.ts` for tabs and session restore, `src/ui.ts` for
rendering, and `src/api.ts` for provider streaming. The remaining modules are
grouped by feature: config, tools, memory, MCP, telemetry, and so on.

## Plugin migration seams

`src/pluginConfig.ts` owns declarative plugin config descriptors,
`src/surfaces.ts` owns contribution registration and generic UI/provider
lookup, `src/protocol.ts` owns CLI protocol entrypoints, and `src/plugins.ts`
owns discovery/activation/reload. Core feature modules consume those registries
instead of importing feature implementations. The built-in plugin inventory and
core contracts are documented in [Plugins](plugins.md).

The built-in `provider-capability` plugin owns context, thinking, and batch
capability probes in `src/plugins/providerCapability.ts` and
`src/plugins/capacity.ts`. Core `src/provider.ts` retains model detection, while
`src/api.ts` and `src/turn.ts` remain the provider runtime and turn-loop
contracts.

## Tests

Unit tests run with Bun's test runner:

```bash
bun test
bun run typecheck
bun test tests/plugin-seams.test.ts tests/plugins.test.ts
bun test tests/main-launch.test.ts tests/acp.test.ts tests/web.test.ts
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
bun run tests/resume-empty-smoke.ts
bun run tests/projectdocs-smoke.ts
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
  While either is set the memory store is **pinned**: `setActiveStore` refuses
  the switch, which is what keeps a suite that sets them from drifting into the
  folder's own database. Without them the store follows the surface (this
  folder's `.cucode/memory.db` for code, a persona's file for chat), and merely
  importing `sessions.ts` opens the folder store on first use.
  A store opened during a test must be closed before its temp directory is
  deleted, or Windows fails with `EBUSY`.
- The captured terminal output is the emulator's re-render, not the app's raw
  bytes, so assertions target rendered text (status row content, wrapped runs)
  rather than the exact escape sequences the app emitted.

## Known caveats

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
