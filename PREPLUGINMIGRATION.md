# Pre-Plugin Migration Plan

Date: 2026-12-28
Scope: turn cucode feature modules into plugin-owned contributions without moving the runtime, provider, session, or TUI core.

## Findings

- Every root `src/*.ts` module is reachable from `src/main.ts`; the current plugin system is contribution-only, not a module-isolation boundary.
- The original plugin set contained only `src/plugins/contextCompaction.ts` and `src/plugins/personaChat.ts`; P1-01 added `skills`, and P1-02 added `provider-profiles`. The original plugins still import core modules (`api`, `config`, `memory`, `personas`, `sessions`, `render`, `main`) because later feature extractions are still in progress.
- Core already consults plugin contributions in several places:
  - `commands.ts` checks plugin commands before built-in commands.
  - `surfaces.ts` provides commands, surfaces, hooks, tools, prompt sections, status segments, config fields, compaction services, and errors.
  - `menu.ts` inserts plugin config rows and plugin tools, and reloads plugins after a config save.
  - `sessions.ts` appends plugin prompt sections and consults surfaces.
  - `turn.ts` consults `pluginCompaction()` and fires lifecycle hooks.
  - `ui.ts` consumes plugin status segments and surface status/transcript fields.
- Current plugin-contribution gaps blocking wholesale migrations:
  1. Plugin config schema/default/env/validation/persistence is hard-coded in `config.ts`; `menu.ts:942` refreshes only compaction/chat keys, and `saveMenu` validates plugin keys explicitly.
  2. No plugin UI contribution API for custom menu rows/forms/pills, overlays/popups, session views, media/transcript rendering, or completion providers.
  3. Built-in plugins are kept active on reload (`plugins.ts:570-573`), so dynamically discovered tools/config rows (skills, MCP) cannot refresh.
  4. Plugin tools receive only `{config, cwd, mode, cucodeMode}`; they lack tab state, shell-background callback, outside permission policy, `askUser`, task-slot/provider-capability context, and plugin tool enable predicates.
  5. No plugin protocol entrypoint contribution for `web` and `acp`; `main.ts` launches them before async plugin loading.
  6. External plugin contexts lack config/cwd in command handlers and activation; built-in plugins can import core helpers, external plugins are not yet portable feature modules.
- Essential core contract (should not migrate wholesale):
  - Runtime/config/framework: `main.ts`, `config.ts`, `plugins.ts`, `surfaces.ts`, `mode.ts`.
  - Session/tab state: `sessions.ts`, `session.ts`, `instances.ts`.
  - Turn/provider/tool runtime: `turn.ts`, `api.ts`, `provider.ts`, `telemetry.ts`, `capacity.ts`, `mistral.ts`, `dsml.ts`, `tools.ts` generic dispatch, `shell.ts`, `taskpool.ts`, `workspace.ts`, `redact.ts`, `diff.ts`, `filematches.ts`, `debug.ts` logging, `modelProfiles.ts`/`providerProfiles.ts` data+application, `stats.ts` sample collection, `speedworker.ts`.
  - TUI/control skeleton: `ui.ts`, `render.ts`, `input.ts`, `dispatch.ts`, `keys.ts`, `composer.ts`, `menu.ts` skeleton/save/reload, `commands.ts` core dispatch, `pickers.ts` generic machinery, `text.ts`, `highlight.ts`, `helptext.ts`, `about.ts` identity, `undo.ts`, `jump.ts`, `image.ts`/`graphics.ts` media infrastructure.
  - Protocol adapters: `web.ts`, `acp.ts`, `html.ts`, `webpage.html` (optional adapters, but currently hard-coded startup paths).
- Already plugin-owned feature logic: compaction (`contextCompaction`) and chat/persona surface (`personaChat`).
- Hybrid feature support files that remain core-coupled: `personas.ts`, `memory.ts`, `memoryscope.ts`, config feature keys, and feature-specific menu/picker/render code.
- Convertible candidates:
  - High: `skills.ts` → `skills` plugin; `personas.ts` → `persona-chat` plugin folder.
  - Medium/high: `mcp.ts` → `mcp-client`; `memory.ts`/`memoryscope.ts` memory presentation → `memory`; `subagents.ts` → `subagents`; media (`image.ts`/`graphics.ts`) later; `web`/`acp` protocol plugins later.
  - Medium/low: provider/profile commands/config rows, debug UI, updates/speed status, stats view, undo popup.
  - Keep core data/behavior for provider profiles, model profiles, provider capability probes, and generic tool/TUI/session plumbing.

## Migration principles

1. Build seams before moving feature files; never leave dual ownership where core still imports a feature module after its plugin exists.
2. Keep the plugin registry as the single lookup point; feature plugins own contributions, core owns generic execution/render/state.
3. Every phase must add/update tests and run the target smoke suite before marking its step done.
4. Built-in plugin modules may import core helpers; external plugins need a richer `PluginContext` contract and documented packaging path.
5. Track every step in cross-session memory: query topic `prepluginmigration` or the step's tracking tag, then update its status after completion. Step statuses in this file are the durable checklist.

## Status legend

- `planned`: not started.
- `active`: currently underway.
- `blocked`: waiting on seam/test dependency.
- `done`: implementation + acceptance tests passed.

## Phase plan overview

| Phase | Goal | Depends on | Exit criteria |
|---|---|---|---|
| P0 | Establish plugin seams and baseline guardrails | current core/plugin baseline | New config/UI/tool/lifecycle/protocol seams unit-tested and documented |
| P1 | Extract low-risk contribution features | P0-02/03/04/09 | Skills, provider/profile UI commands, debug UI, update check are plugin-owned; core imports removed |
| P2 | Extract stateful feature modules | P0-03/04/05, P1 | Subagents, MCP, memory presentation, persona logic are plugin-owned; direct core imports removed |
| P3 | Extract UI/media/session feature modules | P0-04, P1/P2 | Stats/undo/speed/media contributions are plugin-owned with generic core seams |
| P4 | Extract protocol adapters and capability plugins | P0-06/07, P1-P3 | Web/ACP/protocol and optional provider-capability plugins run through plugin entrypoints; final audit passes |

## Phase 0 — Plugin seams and baseline guardrails

Goal: make the plugin contract strong enough for feature modules to leave core safely. No feature migration starts until the relevant seam is tested.

| ID | Status | Depends on | Tracking key | Goal | Core files/seams | Acceptance |
|---|---|---|---|---|---|---|
| P0-01 | done | — | prepluginmigration/P0-01 | Baseline dependency audit and guardrail inventory | Record root `src` dependency graph, plugin registry calls, feature core imports, and smoke suite list | Dependency report committed in this file; guardrail tests identified and reproducible |
| P0-02 | done | P0-01 | prepluginmigration/P0-02 | Plugin config schema/default/env/validation/persistence extension | `config.ts`, `menu.ts`, `plugins.ts`, `surfaces.ts`; plugin-declared config descriptors; generic load/save/env validation; generic `refreshPluginConfigField`; remove key special cases after compatibility tests | Plugin config keys persist through load/save/reload; menu validation uses descriptor; tests for plugin config row save/refresh |
| P0-03 | done | P0-02 | prepluginmigration/P0-03 | Dynamic contribution lifecycle and built-in reload rebuild | `plugins.ts`, `surfaces.ts`, `commands.ts`, `menu.ts`; register/unregister on reload/hooks; rebuild built-ins instead of keeping frozen active entries; dynamic tools/config fields/commands refresh | Reload can rebuild built-in plugin contributions; disabled plugin contributions disappear cleanly; dynamic discovery tests pass |
| P0-04 | done | P0-02/03 | prepluginmigration/P0-04 | Plugin UI contribution contract | `surfaces.ts`, `plugins.ts`, `ui.ts`, `render.ts`, `menu.ts`, `pickers.ts`, `dispatch.ts`, `composer.ts`; menu rows/forms/pills/actions, overlays/popups/pickers, session views/tabs, media/transcript render hooks, completion providers, key/click hooks | Generic plugin UI contribution types and fallback paths unit-tested; plugin UI smoke test passes |
| P0-05 | done | P0-03 | prepluginmigration/P0-05 | Rich plugin tool execution context, enable predicates, plan/write policy | `surfaces.ts`, `tools.ts`, `turn.ts`, `mode.ts`, `config.ts`, `menu.ts`; `PluginToolContext` with state, shell-background callback, outside policy, askUser, task slots/provider capability; plugin tool enable predicate/config switch; plan-mode write policy; metadata/purpose rows | Plugin tool tests cover nested `runTool`, approval, `askUser`, shell background, tool switch off, plan mode refusal |
| P0-06 | done | P0-01 | prepluginmigration/P0-06 | Provider/profile/worker contribution seam decision | `provider.ts`, `capacity.ts`, `modelProfiles.ts`, `providerProfiles.ts`, `telemetry.ts`, `speedworker.ts`, `api.ts`, `turn.ts`, `main.ts`, `sessions.ts`, `ui.ts`; define plugin contribution points for provider capability detection, model/provider profile UI vs core application, speed worker/status lifecycle, hook payloads | Seam contract documented; provider/profile tests and worker lifecycle tests pass; core consumers read contribution seam |
| P0-07 | done | P0-04 | prepluginmigration/P0-07 | Protocol entrypoint contribution seam | `main.ts`, `web.ts`, `acp.ts`, `html.ts`; register protocol plugins by mode/entrypoint, start before TUI frame, own server/stdio transport, shutdown; generic CLI dispatch reads protocol registry | Protocol plugin smoke tests cover startup ordering, stdout isolation for ACP, web server stop, CLI mode resolution |
| P0-08 | done | P0-02 | prepluginmigration/P0-08 | External plugin context and packaging contract | `plugins.ts`, `surfaces.ts`, `config.ts`; plugin context receives config/cwd/AppState in activation, commands, hooks, status/config callbacks; documented module import/bundle path; diagnostics/error contract | External plugin test verifies config/cwd access, disposal, reload/re-import, diagnostics; docs/plugins.md updated |
| P0-09 | done | P0-02..08 | prepluginmigration/P0-09 | Seam verification and migration guardrails | `docs/plugins.md`, `docs/development.md`, tests; lock contribution contracts; add regression checks preventing feature core imports after migration | `bun test`, `bun run typecheck`, plugin/smoke guardrail tests pass; seam documentation published; Phase 0 exit criteria met |

### P0-01 baseline dependency audit

- **Core contract retained:** `main.ts`, `config.ts`, `plugins.ts`, `surfaces.ts`, `mode.ts`; session/tab state in `sessions.ts`, `session.ts`, `instances.ts`; turn/provider/tool runtime in `turn.ts`, `api.ts`, `provider.ts`, `tools.ts`, `shell.ts`, `taskpool.ts`, and the other core modules listed above.
- **Contribution lookup points:** `commands.ts` resolves plugin commands; `menu.ts` resolves plugin config/tool rows; `sessions.ts` resolves prompt sections/surfaces; `turn.ts` resolves compaction and lifecycle hooks; `ui.ts`/`render.ts` resolve status, transcript, and session-view contributions; `telemetry.ts` resolves provider capabilities and worker lifecycle.
- **Feature-coupled modules at baseline:** `skills.ts`, `mcp.ts`, `memory.ts`/`memoryscope.ts`, `subagents.ts`, `personas.ts`, `image.ts`/`graphics.ts`, `web.ts`, and `acp.ts`. Their extraction remains in P1-P4; the P0 work adds seams rather than moving those implementations.
- **Reproducible guardrails:** `bun test tests/plugins.test.ts tests/plugin-seams.test.ts`, `bun test tests/config-layers.test.ts tests/config-menu.test.ts tests/mode.test.ts tests/tools-switch.test.ts`, and `bun test tests/main-launch.test.ts tests/acp.test.ts tests/web.test.ts`. The full `bun test --path-ignore-patterns "tmp/**"` and `bun run typecheck` gates remain required for P0-09.

### P0-09 verification

- `bun x tsc -p tsconfig.json --noEmit --pretty false --incremental false`: passed.
- Plugin/config/UI/tool/provider/protocol tests and `tests/plugins-smoke.ts`: passed.
- `tests/main-launch.test.ts`, `tests/acp.test.ts`, and `tests/web.test.ts`: 11 passed.
- Full default `bun test --path-ignore-patterns "tmp/**"`: 857 passed, 0 failed in the final isolated run. The earlier two `api-degrade` failures were fixed by pinning `reasoningInContext: true` in that test fixture instead of inheriting the saved workspace preference.
- A concurrent smoke/full-suite run also produced two timing-related failures in `capacity.test.ts` and `speed.test.ts`; both suites passed standalone and the isolated full rerun passed, so smoke tests should not run concurrently with the regression gate.

Exit Phase 0 when: P0-01..09 are `done`, seam contracts are documented, plugin tests cover config/UI/tools/lifecycle/protocol/external context, and no regression appears in existing smoke tests.

## Phase 1 — Low-risk contribution extractions

Goal: move features that fit existing contribution types (command, config field, prompt section, status segment, hook, tool) and eliminate their direct core imports.

| ID | Status | Depends on | Tracking key | Target plugin/file | Goal/work | Acceptance |
|---|---|---|---|---|---|---|
| P1-01 | done | P0-02/03/04/09 | prepluginmigration/P1-01 | `skills` plugin; move `src/skills.ts` feature into `src/plugins/skills.ts` | Register skill index prompt section, `skill` tool, `/skill:name` colon command + `/skill`, Skills config rows (`skillsEnabled`/`skillState`), completion provider for skill names; remove `skills.ts` imports from `sessions.ts`, `tools.ts`, `commands.ts`, `composer.ts`, `menu.ts`, `main.ts` by reading plugin contributions | Skill discovery/index/tool/command/state tests pass; disabling plugin hides skill command/tool/index; no core skill imports |
| P1-02 | done | P0-02/03/04 | prepluginmigration/P1-02 | `provider-profiles` plugin (UI/commands) with core `providerProfiles.ts`/`modelProfiles.ts` retained | Move `/provider`, `/profile`, `/models`, `/model` command handlers, Connection menu profile/server/model rows and model provider popup picker into plugin UI/config contributions; keep profile normalization and application contracts in core | Provider/profile/model command tests and picker smoke pass; core config/API still apply profiles; feature command cases removed from `commands.ts` |
| P1-03 | done | P0-02/03 | prepluginmigration/P1-03 | `debug-log` plugin (UI/commands) with `debug.ts` logging retained core | Move Debug menu channel rows, `/debug`, `/actions` viewer commands and debug config field descriptors into plugin; keep `debugCall`/action log storage in `debug.ts` core | Debug/actions smoke pass; channel rows save/reload; logging still available to core modules |
| P1-04 | done | P0-02/04/06 | prepluginmigration/P1-04 | `updates` plugin; split release portion of `about.ts`/`telemetry.ts` | Move `fetchLatestRelease`, update state, `updateText`, `startUpdateCheck`, About Updates row and startup check into plugin hook/config field/status contribution; keep `appVersion`/`buildInfo`/`GITHUB_URL` identity core | About smoke pass; update check can be disabled/cleared; CLI version/build identity still core |
| P1-05 | done | P0-02/04, P1-01..04 | prepluginmigration/P1-05 | Core cleanup in `commands.ts`, `menu.ts`, `composer.ts`, `helptext.ts` | Remove duplicate feature command cases, feature menu generators and feature help vocabulary; keep core commands (`help`, `quit`, `exit`, `clear`, `config`, `reload`, `plugins`, session/tab/queue/control commands) and generic command dispatch | Disabled plugin command unavailable; enabled plugin command wins before core; `/help` uses plugin command descriptions; menu tabs are plugin-owned |
| P1-06 | done | P1-01..05 | prepluginmigration/P1-06 | Phase 1 regression gate | Run plugin, config-menu, reload, skill/provider/debug/about smoke tests; verify disabling each plugin removes all its contributions and core imports | Exit Phase 1: all P1 checks pass; `typecheck` passes; no feature imports left for migrated modules |

### P1-01 verification

- `tests/skills.test.ts`, `tests/skill-completion.test.ts`, `tests/plugins.test.ts`, and `tests/plugin-seams.test.ts`: passed.
- `tests/skills-smoke.ts`: 7/7 checks passed; `tests/menu-extras-smoke.ts`: 5/5 checks passed.
- No `skills.ts` imports remain in `sessions.ts`, `tools.ts`, `commands.ts`, `composer.ts`, `menu.ts`, or `main.ts`; disabling `skills` removes its command, tool, prompt index, and config rows.
- `tests/acp.test.ts` and `tests/web.test.ts`: passed after adding plugin tool definitions to both protocol request paths; typecheck passed.

### P1-02 verification

- Provider/profile/model/config-menu/plugin suites: 55 passed; plugin and seam suites including the picker overlay test: 17 passed.
- `tests/model-gate-smoke.ts`: GATE SMOKE PASS; `tests/plugins-smoke.ts`: all checks passed; `tests/menu-extras-smoke.ts`: 5/5 checks passed.
- The provider plugin owns all four command handlers, Connection rows, and the model-picker overlay; core `commands.ts`, `dispatch.ts`, `input.ts`, and `pickers.ts` no longer contain those feature handlers.
- Typecheck and `git diff --check`: passed; final isolated full suite: 857 passed, 0 failed.

### P1-03 verification

- `tests/debug-smoke.ts`: all checks passed; debug and action commands are plugin-owned while `debug.ts` remains the logging contract.
- Debug plugin disable/re-enable coverage and plugin/seam suites: passed.

### P1-04 verification

- `tests/about-smoke.ts`: 7/7 checks passed; `tests/about.test.ts`: passed.
- Updates plugin startup/menu-open hooks and About row disable/re-enable coverage: passed.

### P1-05 verification

- `tests/plugins-smoke.ts`: all checks passed; `tests/menu-extras-smoke.ts`: 5/5 checks passed.
- Plugin/config-menu/skill-completion suites and typecheck: passed; feature-named menu placeholders and duplicate skill help entries removed.

### P1-06 verification

- Final isolated `bun test --path-ignore-patterns 'tmp/**' --timeout 15000`: 858 passed, 0 failed.
- Typecheck and `git diff --check`: passed; Phase 1 exit criteria are met.

Exit Phase 1 when: P1-01..06 are `done`, feature plugins are loadable/disableable/reloadable, tests pass, and migrated modules no longer appear in core imports.

## Phase 2 — Stateful feature module extractions

Goal: move features whose runtime state is currently hard-wired in core (`subagents`, MCP connections, memory stores/commands, persona profiles) behind plugin contributions and generic core contracts.

| ID | Status | Depends on | Tracking key | Target plugin/file | Goal/work | Acceptance |
|---|---|---|---|---|---|---|
| P2-01 | done | P0-05, P1-06 | prepluginmigration/P2-01 | `subagents` plugin; move `src/subagents.ts` tool implementation | Register `subagent` tool and tool switch/config row + prompt section; use expanded PluginToolContext for nested `runTool`, task slots, provider delegation capability, approval/askUser/shell callbacks, plan/build policy; remove subagents imports from `tools.ts`/`menu.ts` | Parallel/subagent tool tests pass; tool switch off refuses plugin tool; plan mode enforces write policy; capability unknown disables or refuses cleanly |
| P2-02 | done | P0-03/04/05, P1-06 | prepluginmigration/P2-02 | `mcp-client` plugin; move `src/mcp.ts` protocol client and connection map | Register dynamic MCP tools per connected server through dynamic tool lifecycle; move `/mcp` command, MCP menu list/tools/form/pills to plugin UI/config contributions; own connection lifecycle on configReload/sessionStart/shutdown; replace direct `callMcpTool`/`isMcpToolName` paths in `turn.ts`, `tools.ts`, `menu.ts`, `acp.ts` with plugin tool registry/context | MCP connect/toggle/tool-call/list/reconnect tests pass; disabling plugin removes MCP tools/commands/menu rows; reload reconnects correctly |
| P2-03 | done | P0-02/03/04/05, P1 | prepluginmigration/P2-03 | `memory` plugin; split `src/memory.ts`/`src/memoryscope.ts` presentation and storage behind core contract | Keep minimal `MemoryStore`/store-selection contract in core seams (`surfaces.ts`/`memoryscope.ts` or core types); plugin owns memory storage/search, prompt block section, `remember`/`recall` tools, `/memory` commands, config fields, manage overlay UI, saved-session/reinject/compaction hooks; adapt `personaChat` chat memory hooks to plugin contribution | Memory, memory-manager, memory-inject, persona chat memory tests pass; disabling plugin hides memory prompt/tools/commands/overlay; core sessions/turn consult contributions instead of memory imports |
| P2-04 | done | P0-03/04, P1, P2-03 | prepluginmigration/P2-04 | `persona-chat` plugin folder; move `src/personas.ts` profile/chooser logic | Keep minimal core persona state/type contract; move profile scan/create/SOUL/prompt/chooser/wizard logic into persona-chat plugin; register persona picker/wizard/completion via plugin UI contribution; adapt `commands.ts`, `composer.ts`, `dispatch.ts`, `pickers.ts`, `sessions.ts`, `memoryscope.ts`, `surfaces.ts`, `ui.ts` to surface callbacks and plugin contributions | Chat/persona/start-screen/soul/nick/session restore tests pass; disabling persona-chat leaves only code surface; persona profiles/SOUL remain editable; no persona feature imports left in core |
| P2-05 | done | P2-01..04 | prepluginmigration/P2-05 | Phase 2 regression gate | Run plugin/reload, memory/persona/chat/mcp/subagent/parallel tests; audit imports/contributions; verify disable/enable/reload behavior for all new plugins | Exit Phase 2: all P2 checks pass; `typecheck` passes; migrated modules no longer imported by core feature paths |

### P2-01 verification

- Subagent and plugin suites: passed, including capability refusal, nested tools, abort handling, and disable/re-enable coverage.
- `tests/subagent-tab-smoke.ts`: all checks passed; `tests/parallel-tools-smoke.ts`: 3/3 checks passed after the fixture began answering non-streaming capability probes separately.
- Full isolated regression suite: 859 passed, 0 failed; typecheck and diff check passed.

### P2-02 verification

- MCP transport/menu and plugin suites: 45 passed; MCP disable/re-enable coverage: passed.
- Full isolated regression suite: 860 passed, 0 failed; typecheck and diff check passed.
- MCP startup/reload hooks own connection creation and disposal closes active connections.

### P2-03 verification

- Memory, memory-manager, persona-memory, and plugin suites: 50 passed; memory smoke scripts: all checks passed.
- Full isolated regression suite: 861 passed, 0 failed; web suite: 4 passed; typecheck and diff check passed.
- Memory plugin owns remember/recall tools, `/memory`, prompt section, config fields, and disposable manager overlay; core retains the store contract.

### P2-04 verification

- Persona, chat, start-screen, session-restore, and plugin suites: 49 passed; strengthened persona-chat disable/re-enable assertions passed.
- Full isolated regression suite: 861 passed, 0 failed; web suite: 4 passed; typecheck and diff check passed.
- `src/personas.ts` moved to `src/plugins/personaProfiles.ts`; imports and test fixtures now use the plugin-owned module.

### P2-05 verification

- Combined plugin/reload, memory, persona/chat, MCP, and subagent suites: 118 passed, 0 failed.
- `tests/parallel-tools-smoke.ts`: 3/3 checks passed; full isolated regression suite: 861 passed, 0 failed.
- Typecheck and diff check passed. Legacy `src/personas.ts` and `src/skills.ts` import paths are gone; extracted plugin modules remain the core contract consumers.

Exit Phase 2 when: P2-01..05 are `done`, dynamic plugin tools/config/UI contributions survive reload, all stateful feature plugins can be disabled without breaking core code mode, and regression tests pass.

## Phase 3 — UI, media, and session-feature contributions

Goal: move feature-specific presentation and session views into plugin UI contributions while keeping generic TUI/session/media infrastructure core.

| ID | Status | Depends on | Tracking key | Target plugin/file | Goal/work | Acceptance |
|---|---|---|---|---|---|---|
| P3-01 | done | P0-04, P1-06, P2-05 | prepluginmigration/P3-01 | `stats-view` plugin (uses core `stats.ts` sample data contract) | Move `/stats` command, compact popup and full Stats session view into plugin UI contribution; keep `stats.ts` aggregation/sampling core contract exposed via contribution/hook payload | `tests/stats.test.ts`, `stats-window.test.ts`, `stats-tab-smoke.ts` pass; disabling plugin removes Stats view/command but samples still record |
| P3-02 | done | P0-04, P1-06, P2-05 | prepluginmigration/P3-02 | `undo-picker` plugin (uses core session undo contract) | Move `/undo` command, undo/delete selection popup and picker contributions to plugin UI; adapt undo session helpers to plugin-provided selection callback; remove picker feature branches from `pickers.ts`/`menu.ts` | `tests/undo.test.ts`, `undo-picker.test.ts`, `delete-smoke.ts` pass; disabled plugin hides undo command/popup; session deletion helpers remain core |
| P3-03 | done | P0-04/06, P1-06, P2-05 | prepluginmigration/P3-03 | `speed-status` plugin (worker lifecycle/status, uses telemetry seam) | Move speedworker worker lifecycle, live status segment, thinking/speed updates and config row into plugin hooks/config/status contributions; keep telemetry/token timing core seam | `tests/speed.test.ts`, `status-live-smoke.ts`, `status-row-width.test.ts`, `reasoning-smoke.ts` pass; disabled plugin removes speed status; core telemetry still records data |
| P3-04 | done | P0-04/06, P1-06, P2-05 | prepluginmigration/P3-04 | `media-render` plugin for image/graphics preview features | Move image/graphics preview tool and transcript/render contributions (read-file image preview, graphics pan/reset hints, kitty/sixel image handling) into plugin UI/media hooks; keep media infrastructure helpers as core contract or plugin-owned helper behind contribution interface; remove feature-specific render branches from `ui.ts`/`render.ts` | `tests/image.test.ts`, `image-smoke.ts`, `image-vision-smoke.ts`, `scroll-image-smoke.ts`, `graphics.test.ts`, `kitty-smoke.ts`, `sixel-smoke.ts` pass; disabling plugin hides previews without breaking generic file-read tool |
| P3-05 | done | P3-01..04 | prepluginmigration/P3-05 | Phase 3 regression gate | Run stats/undo/speed/media/UI smoke tests, plugin reload smoke, job-monitor, scroll/image tests; audit feature render branches removed; verify disable/enable behavior | Exit Phase 3: all P3 checks pass; typecheck passes; no feature-specific UI/picker/render branches left in core for migrated features |

### P3-01 verification

- Stats, Stats-window, and plugin suites: 31 passed; Stats ownership disable/re-enable test passed.
- `tests/stats-tab-smoke.ts`: all four checks passed; full isolated regression suite: 862 passed, 0 failed.
- `stats-view` owns `/stats` and the full Stats session view; generic session views now support insertion order and render width.

### P3-02 verification

- Undo, undo-picker, and plugin suites: 25 passed; undo ownership disable/re-enable test passed.
- `tests/delete-smoke.ts`: passed; full isolated regression suite: 863 passed, 0 failed.
- `undo-picker` owns `/undo` and its overlay; core picker and undo modules remain the session contracts.

### P3-03 verification

- Speed, status-width, and plugin suites: 61 passed; speed ownership disable/re-enable test passed.
- `status-live-smoke.ts`: 4/4 checks passed; `reasoning-smoke.ts`: all checks passed.
- Full isolated regression suite: 864 passed, 0 failed; typecheck and diff check passed.
- `speed-status` owns the worker contribution, inline tok/s segment, and Show thinking row; `speedworker.ts` moved into the plugin folder.

### P3-04 verification

- Image, graphics, scale-binding, and plugin suites: 50 passed; media ownership test passed.
- Image, image-vision, scroll-image, kitty, and sixel smoke scripts: all checks passed.
- Full isolated regression suite: 865 passed, 0 failed; typecheck and diff check passed.
- `media-render` owns the Image vision row; image/graphics modules moved into the plugin folder with plain-text fallback when disabled.

### P3-05 verification

- UI, scrollbar, job-monitor, and plugin suites: 42 passed, 0 failed.
- Plugin reload smoke: all checks passed; job-monitor smoke: 7/7; scroll, scroll-paging, and tool-box scroll smokes: all checks passed.
- Full isolated regression suite: 865 passed, 0 failed; final typecheck and diff check passed.

Exit Phase 3 when: P3-01..05 are `done`, feature UI/media contributions are plugin-owned, generic core fallbacks exist, and all listed smoke suites pass.

## Phase 4 — Protocol adapters, capability plugin, and final audit

Goal: make protocol/entry points and optional provider capability features plugin-owned, then retire hard-wired core paths and close the migration checklist.

| ID | Status | Depends on | Tracking key | Target plugin/file | Goal/work | Acceptance |
|---|---|---|---|---|---|---|
| P4-01 | done | P0-07, P1-06, P2-05, P3-05 | prepluginmigration/P4-01 | `web-server` plugin; move `src/web.ts`, `src/html.ts`, `src/webpage.html` into plugin folder | Register protocol entrypoint contribution for `web`; start server through plugin registry before TUI; own HTTP/SSE transport, config sync hooks and shutdown; generic CLI mode dispatch no longer hard-codes `process.argv[2] === "web"` | `tests/web.test.ts`, main-launch mode resolution, web startup/shutdown smoke pass; disabling plugin removes web mode or falls back cleanly; plugin owns HTML transport |
| P4-02 | done | P0-07, P1-06, P2-05, P3-05 | prepluginmigration/P4-02 | `acp-server` plugin; move `src/acp.ts` into plugin folder | Register protocol entrypoint contribution for `acp`; own JSON-RPC/stdio transport and stdout isolation; ensure protocol plugins start before terminal/TUI frame and shutdown cleanly; remove `process.argv[2] === "acp"` hard-coded startup | `tests/acp.test.ts`, `tests/main-launch.test.ts`, stdout isolation/clean shutdown smoke pass; disabling plugin leaves CLI/TUI path unaffected |
| P4-03 | done | P0-06, P0-07, P1-06, P2-05 | prepluginmigration/P4-03 | `provider-capability` plugin (decision from P0-06); move feature probes from `provider.ts`/`capacity.ts`/`telemetry.ts` | If seam supports it, move provider capability detection, capacity/probe telemetry and profile application helpers into plugin contributions while keeping provider runtime (`api.ts`), model profiles contract and turn loop core; register provider/profile contributions consumed by core | `provider.test.ts`, `capacity.test.ts`, `provider-profiles.test.ts`, `parallel-tools-smoke.ts`, `thinking-router.test.ts` pass; core API/turn loop consumes plugin capability/profile data without importing moved probes |
| P4-04 | done | P0-P3 all gates, P4-01..03 | prepluginmigration/P4-04 | Final audit, docs, cleanup, and memory closure | Remove leftover feature imports/branches; update `docs/plugins.md`, `docs/development.md`, README plugin/migration notes; rerun typecheck and full targeted smoke regression; update `PREPLUGINMIGRATION.md` statuses and record final memory state | Full migration checklist `done`; typecheck passes; plugin/reload/web/acp/provider/image/memory/skill/mcp/persona/compact/job smoke suites pass; docs describe plugin-owned feature list and remaining core contracts; no dead feature paths |

### P4-01 verification

- Web, main-launch, ACP, and plugin suites: 11 passed; web protocol ownership test passed.
- Full isolated regression suite: 866 passed, 0 failed; typecheck and diff check passed.
- `web-server` owns the web protocol entrypoint; `web.ts`, `html.ts`, and `webpage.html` moved into the plugin folder.

### P4-02 verification

- ACP, main-launch, web, and plugin suites: 30 passed, 0 failed; ACP protocol ownership test passed.
- Full isolated regression suite: 867 passed, 0 failed; typecheck and diff check passed.
- `acp-server` owns the ACP protocol entrypoint; `acp.ts` moved into the plugin folder and the hard-coded core ACP adapter was removed.

### P4-03 verification

- Provider, capacity, provider-profile, parallel-tools, and thinking-router suites: 52 passed, 0 failed.
- Plugin ownership suite: 21 passed, 0 failed, including provider-capability disable/re-enable coverage.
- Typecheck passed. `provider-capability` owns context, thinking, and batch probes; core model detection, API runtime, and turn loop remain in place.

Exit Phase 4 / overall migration when: P4-01..04 are `done`, all phases' exit criteria hold, full regression passes, and every tracking key is marked `done` in memory and this file.

### P4-04 verification

- Final isolated regression suite: 872 passed, 0 failed; typecheck and `git diff --check` passed.
- Plugin/reload, protocol, provider, image, memory, skill, MCP, persona, compaction, and job smoke/unit coverage passed. Memory manager: 11/11; fallback/resume: 17/17; parallel tools: 3/3.
- Updated the plugin documentation, README migration link, development core-contract notes, and subagent capacity path. Smoke synchronization now waits for rendered startup/menu state and recognizes both compaction request shapes.

## Tracking every step in memory

- Each step above has a unique tracking key `prepluginmigration/<ID>`; cross-session memory records hold its status, goal, dependencies and acceptance criteria.
- Before starting a step: recall the key/topic to confirm dependencies and prior status.
- While in progress: change status to `active` (or `blocked` with the missing seam/test).
- On completion: record the concrete verification result and mark `done`; after the phase gate passes, close the phase exit record.
- Do not delete step records; keep audit history so later sessions can recover the plan even when this file is read partially.

## Execution and verification rules

- Run `bun run typecheck` and `bun test --path-ignore-patterns "tmp/**"` after seam changes and phase gates; run targeted smoke tests before marking a step done.
- Keep plugin enable/disable/reload tests using temp `CUCODE_HOME`/`USERPROFILE` as in `tests/plugins-smoke.ts`; verify disabled plugins remove commands, tools, menu/config rows and prompt sections.
- Terminal smoke tests must poll rendered state and force full-redraw probes by alternating resize row counts; no fixed waits. The reload smoke relies on reporting reload first and starting deferred provider detection 600 ms later on a separate terminal batch.
- Run compaction smoke suites with a longer timeout (90 s), not `timeout 30`.
- Record concrete verification output/checks in the step memory before status `done`; if a step is blocked, name the missing seam or failing smoke test.

## Risks, decisions, and rollback notes

- UI contribution API must stay generic and minimal; over-expanding plugin UI types risks replacing core TUI structure. Prefer plugin-owned row/form/view hooks plus generic fallbacks.
- Built-in plugin reload rebuild can introduce module cycles (`plugins.ts` ↔ `surfaces.ts` via persona chat); keep surfaces/types separate from registry and re-activate through controlled rebuild path.
- Memory split preserves a minimal core `MemoryStore`/store-selection contract; plugin owns presentation and storage implementation to avoid persona-chat cycles.
- MCP dynamic tools and connections must clean up on plugin disable, config reload and shutdown; keep connection ownership solely in plugin.
- Protocol plugins change startup order: protocol entrypoints start before terminal/TUI frame; ACP must isolate stdout, web must stop its server on shutdown.
- Provider capability migration (P4-03) is conditional on the P0-06 seam decision; if seam cannot isolate probes, keep provider/capacity helpers core and defer that step.
- Media plugin should not replace generic file-read behavior; when disabled, core must still read files and render plain text.
- Rollback rule: each migrated feature plugin must leave a generic core fallback path (core commands/config/TUI/session/tools behavior) that works when the plugin is disabled; compatibility config keys remain until plugin descriptors cover them.
- No dual ownership: after a migration step, core feature handlers/imports/render branches must be removed, not left as duplicated fallback feature code.

## Critical path and recommended order

1. P0-02 → P0-03 → P0-04 → P0-05 → P0-09 (minimum seam set).
2. P0-01 → P0-08 and P0-06/P0-07 can run in parallel with P0-04/P0-05 seam work.
3. After P0-09: P1-01..04 in parallel, P1-05 cleanup, P1-06 gate.
4. P2-01..04 in parallel where dependencies permit; P2-05 gate.
5. P3-01..04 in parallel; P3-05 gate.
6. P4-01..03 after P0-07/P0-06; P4-04 audit closes plan.

Current status: P0-01..P0-09, P1-01..P1-06, P2-01..P2-05, P3-01..P3-05 and P4-01..P4-04 are `done`; the final isolated full suite passes (872 tests). All migration phases are complete.
