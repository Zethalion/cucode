# CHANGES.md — uncommitted working-tree summary

> Scratch summary of everything sitting uncommitted on top of `d3b6ebfa`
> (`fix(turn): name empty-reply stalls and arm empty-Enter resume`, after
> `649e4f1c` Qwen 3.8 reason_mods levels + picker windowing, and `e35e4060`
> v0.1.3d). This file is intentionally **untracked** — it is a handoff note,
> not a deliverable. Verified state at time of writing: `bun x tsc --noEmit`
> `bun x tsc --noEmit` clean; final isolated `bun test` 871 pass / 0 fail;
> `menu-extras-smoke` 5/5; `think-pick-smoke` 12/12.

Four bodies of work are in the tree, separable into independent commits:

- **A. Thinking-level browser** (this session's feature) — profile-card level
  docs + pink-ribbon explanation pane + `/thinking` autotab trigger.
- **B. TUI input/menu fixes** (this session's debugging) — split-escape decoder,
  start-screen key routing, a tools→ui import-cycle TDZ break, and the
  menu-extras smoke rewrite that exposed them.
- **C. Project-docs ingestion** (earlier session, still uncommitted) —
  AGENTS.md / HANDOVER.md auto-ingest, its docs, tests, and the subagent-rules
  hookup.
- **D. Prefix-cache fixes** (this session) — the compaction summarizer rides
  the live prompt instead of opening a second conversation, reasoning replay
  follows the connected model, and the nemochonk run config raises the
  parked-conversation budget.

---

## A. Thinking-level browser for the qwen38-next card

### What it does
The qwen3.8-flash-next serve (DavidAU abliterated IQ3_S pack) states 41
"thinking levels" — a mix of effort levels and persona modes baked into the
GGUF's chat template. cucode now documents every one of them in the model's
profile card and shows them in a browser popup: **Tab on `/thinking`** (or
clicking the status-row `think` segment) opens the level picker, and a pink
accent-ribbon band under the list explains whatever row the ▸ marker sits on.
38 of the 41 are tagged `extended` (family extras); the template's own effort
ladder (`low` / `medium` / `xhigh`) stays untagged.

### Card data — `profiles/qwen38-next.json`
- New `thinkingLevels`: object of all 41 level names → one-line explanations,
  mined from the served template
  (`C:\Apps\Strata-data\packs\iq3_s_abliterated\tokenizer\chat_template.jinja`,
  DavidAU's "Custom Reasoning // Instruction System"). Covers the effort
  ladder (`low`, `medium`, `xhigh`, `ultra`), `off`, the framework modes
  (`omni`, `deeptree`, `hyper`, `socrates`, `logic`, `help`, `einstein`,
  `spoon`, `holodeck`, `prompt`), the persona/character modes (`pkd`, `musk`,
  `curie`, `007`, `joe`, `neo`, `stark`, `matlock`, `house`, `vader`, `joker`,
  `quinn`), the multi-persona supers (`brainstorm`, `business`, `coder`,
  `comedy`, `story`, `teacher`), and the eight `x`-prefixed max-deliberation
  variants.
- New `extendedThinkingLevels`: the 38 names that are template bolt-ons rather
  than native effort levels (`low`/`medium`/`xhigh` deliberately excluded).
- A `notes` entry recording the provenance: the template path, the model
  lineage, and the `{REASON:name}` / `{REASON:iname}` in-prompt syntax.
- All existing fields (`id`, `patterns`, `set`, `addendum`, `dsml`, prior
  notes) survive byte-identical; the file was rewritten with
  `JSON.stringify(..., 2)`.

### Parser — `src/modelProfiles.ts`
- `ModelProfile` gains two optional fields:
  `thinkingLevels?: Record<string, string>` and
  `extendedThinkingLevels?: string[]`, each with doc comments stating the
  contract (keys are level names as the engine reports them; the picker reads
  them; `notes`-style, never sent to a provider).
- `parseProfile` validates both: `thinkingLevels` must be an object of
  non-empty string descriptions (keys/values trimmed, keys lowercased so they
  match the engine's lowercase level reporting); `extendedThinkingLevels` must
  be an array of non-empty strings (trimmed, lowercased). Bad shapes push
  load problems and skip the offending entry, matching how `set`/`dsml`
  already degrade.

### Picker state — `src/input.ts`
- `thinkPick` grows `descriptions: Record<string, string>` and
  `extended: string[]`.
- `openThinkPick()` looks up the active card via
  `profileForModel(config.model)` and snapshots both fields into the open
  picker; a serve with no card (or no entries) gets `{}` / `[]` and the old
  plain list. New import: `profileForModel` from `./modelProfiles` (verified
  leaf module — node builtins + type-only config import — so no cycle).

### Tab trigger — `src/composer.ts`
- `completeSlashCommand()` gains an early branch: input matching
  `/^thinking\s*$/i` calls `openThinkPick()` and returns, *before* the
  command-name cycle. Rationale in the comment: on a 40-mode serve the
  explained list is the useful completion; the picker itself takes arrows,
  digits and Enter from there. A partial command (`/thi`) still cycles
  normally (first match is `/think`, alphabetical).
- `openThinkPick` added to the `./input` import line.

### Rendering — `src/ui.ts`
- `renderThinkPick` takes a 6th parameter `info: ThinkPickInfo`
  (`descriptions`, `extended`, `rows`); positional signature otherwise
  unchanged, default `{}` keeps every old call site and test valid.
- List rows now carry tags: `(engine default)` as before, else `extended` in
  magenta when the card lists the name as a family extra.
- **The browser pane**: when the highlighted level has a description and the
  terminal is ≥26 rows, the box grows band rows under the list in the chat
  persona window's format — `toolBoxLine` over `INPUT_BG` (`48;5;236`) with a
  left accent ribbon. The ribbon is **pink** (`\x1b[35m▍`), deliberately not
  the shell box's yellow, so the pane reads as explanation, not tool output.
  Header band: `level · what this level does [· extended mode]`; then up to
  `THINK_PICK_DESC_ROWS` (3) wrapped description lines in `38;5;251`.
- Box width cap raised 50 → 64 so descriptions read well; the hint row splits
  into two rows when the pane is up ("the pink band explains the ▸ row")
  instead of clipping.
- `ScreenState.thinkPick` type widened with the optional
  `descriptions`/`extended`; `renderScreen`'s call site forwards them plus
  `rows`.
- New exported constants/types: `THINK_PICK_DESC_ROWS`, `ThinkPickInfo`.

### Command text — `src/commands.ts`
- `/help` line for `/thinking` now ends "…; Tab opens the level browser".
- Bare `/thinking` output gains the line "Tab on /thinking opens the level
  browser: the list with what each level does."

### Tests
- `tests/think-pick.test.ts` (+3): the pane renders level name + description +
  extended tag on the pink band (asserts `\x1b[35m▍\x1b[39m` and
  `\x1b[48;5;236m` in the raw output); a native level gets no extended tag and
  a cardless serve renders the old plain list; `rows: 20` suppresses the pane
  while `rows: 30` shows it.
- `tests/model-profiles.test.ts` (+1): the qwen38-next card has exactly 41
  described levels, 38 extended, `low`/`medium`/`xhigh` untagged, all keys
  lowercase.
- `tests/composer-history.test.ts` (+2): Tab on `/thinking` opens the picker
  carrying the card's 41 descriptions / 38 extended names and leaves the input
  untouched (model pinned to the served Qwen id for determinism; closed via
  `handleThinkPickKey({kind:"esc"})`); Tab on `/thi` still cycles to `/think`.
- `tests/think-pick-smoke.ts` (flakiness fix, pre-existing failure): the
  smoke's fixed `wait(4300)` sleeps assumed the status note dies at 4s, but
  `info()` schedules `4000 + 40ms/char` (~6.2s for "Thinking level set to
  high…"), so the click helper sampled a note-covered status row and threw
  "no ctx segment on status row". Reproduced on pristine HEAD (worktree test),
  so not a regression from this feature. Replaced all three fixed sleeps with
  a `waitStatusRow()` poll (250ms × 40 until the ctx readout is visible) and
  added a debug dump of the screen tail on failure. Now 12/12.

---

## B. TUI input & menu fixes (surfaced by menu-extras-smoke)

### Split-escape decoder — `src/keys.ts` + `src/main.ts`
- Bug: a CSI sequence split across two stdin chunks decoded as a spurious
  `esc` + literal `[C`/`[B` characters — the config menu closed mid-arrow and
  leaked bracket text into the composer.
- `keys.ts`: new `endsInPartialEscape(text): string | null` — returns the
  trailing bare `ESC`, `ESC[`, an in-progress `ESC[…` (no final byte), or a
  lone `ESC O` SS3 designator; complete CSIs (final byte a letter or `~`) and
  two-byte ESC pairs are not held. (The first cut treated `ESC O` itself as a
  final byte — caught by the new unit tests.)
- `main.ts`: `escFrag`/`escFragTimer` module state mirroring the existing
  `pasteFrag`/`crFrag` seams. In the stdin `data` handler: a pending `escFrag`
  is prepended to the new chunk (timer cleared); before decoding,
  `endsInPartialEscape` holds the tail and arms a 25ms flush that re-decodes
  the held bytes as keys if no continuation arrives. Net effect: a genuine
  lone Esc lands 25ms late — single-keypress delay only.
- `tests/keys.test.ts` (+3, in a new `describe("endsInPartialEscape")`):
  held partials (`ESC`, `ESC[`, `ESC[1;5`, mid-chunk `ESC[`, `ESC O`),
  complete sequences not held (`ESC[C`, `ESC[1;5H`, `ESC[200~pasted`, `a\r`),
  and a held tail + continuation decoding as one `down` key.

### Start screen swallowed menu keys — `src/dispatch.ts`
- While the config menu was open on a fresh launch (`state.startScreen` still
  true), the start-screen block ran before the menu handler and ate
  Up/Down/digits — Down never reached the System prompt row (Tab passed, which
  is how it was isolated). Guard changed to
  `if (state.startScreen && !state.menu)` with a comment: the menu sits on top
  on screen, so it owns the keyboard, matching the stacking the rest of the
  router already follows.

### tools→ui import cycle (TDZ) — `src/tools.ts` + `src/text.ts` + `src/ui.ts`
- Bug: `ReferenceError: Cannot access 'TOOL_DEFINITIONS' before initialization`
  — the cycle `tools.ts → ui.ts → plugins → personaChat → main → sessions`
  ran sessions' top-level `applySystemPrompt` before tools.ts's body finished.
- Fix, two halves:
  1. `disabledToolNames` reads `TOOL_DEFINITIONS` **inside the call** (not via
     the derived module-level `BUILTIN_TOOL_NAMES`, which is itself TDZ mid-
     cycle), with a comment explaining the pass.
  2. The edge itself is cut: the pure helper `displayToolArguments` moved to
     `src/text.ts` (zero-import leaf). `tools.ts` imports it from `./text`;
     `ui.ts` imports it from `./text` and **re-exports** it
     (`export { displayToolArguments };`) so importers that pull it from `ui`
     (e.g. tests) keep resolving.

### Smoke rewrite — `tests/menu-extras-smoke.ts`
- Started 0/7, now 5/5 checks. Changes:
  - Navigation counts corrected for the current config-menu group order
    (About group prepended + Plugins group inserted had stalefied them):
    block 1 rights 7→10, block 2 1→3, block 3 4→6.
  - Arrow presses paced ~200ms each (un-paced bursts race the key parser).
  - Numeric row now takes two Enters (commit edit + save menu) before
    `/quit`, and the check reads `config.json` (`maxSteps === 0` for
    "unlimited") instead of screen-scraping.
  - The system-prompt editor checks are functional: open editor, type
    `MENU-EXTRAS-MARKER` (pre-selected text is replaced by typing), Enter
    applies to the menu row, Enter saves the menu, `/quit`, then assert
    `config.json`'s `systemPrompt === "MENU-EXTRAS-MARKER"`. Screen-scraping
    was abandoned because the diff renderer splits runs with escape sequences
    and cursor-addressed redraws collapse in the pty stream.
  - Skills-submenu check (read-only row carries the ▸ selection marker) kept,
    rights retargeted to 6.

---

## C. Project-docs ingestion (earlier session, uncommitted)

### New module — `src/projectdocs.ts` (153 lines)
- Discovers `AGENTS.md` (rules file) and `HANDOVER.md` (living work file) in
  the workspace root; per-file cap `PROJECT_DOC_MAX_CHARS = 12_000` (truncation
  is noted for the model), worker-rules cap `PROJECT_DOC_WORKER_MAX_CHARS =
  4_000`. Exports `discoverProjectDocs`, `projectDocsSnapshot` (content hash
  for change detection), `renderProjectDocsBlock` (head block),
  `projectDocsNoteText` + `ensureProjectDocsNoteMessages` (tail system-message
  path, deduped by the `Project docs changed this session:` marker), and
  `projectRulesForWorker`.

### Wiring
- `src/config.ts`: new `projectDocsEnabled: boolean` (default **on**), loaded
  from `config.json`, env override `CUCODE_PROJECT_DOCS`.
- `src/menu.ts`: config-menu field "Project docs" (on/off cycle) with a full
  hint describing head-vs-tail ingestion and the env knob.
- `src/sessions.ts`: `AppState.projectDocsText` snapshot;
  `PromptBlocks.projectDocsBlock` rendered into the system-prompt head;
  `syncProjectDocs(st)` runs at turn start — no user turn yet → absorb into
  the head (cache-safe, same window thinking detection uses); conversation
  started → the current file set rides as a tail system message, never
  disturbing the cached prefix; files disappearing drops the stale note.
  `restoreCompactSnapshot` seeds the snapshot so a post-compact head doesn't
  double-stack a tail note.
- `src/turn.ts`: `submitPrompt` calls `syncProjectDocs(st)` **before** pushing
  the user message (that's what keeps the head rewritable on a fresh session).
- `src/subagents.ts`: `subagentBrief` takes a `rules` argument; when
  `config.projectDocsEnabled`, workers get AGENTS.md rules (≤4k chars) in
  their system brief.
- `src/main.ts`: `AppState.projectDocsText` field documented.

### Docs & tests
- New `docs/project-docs.md` (60 lines) + index row in `docs/README.md`;
  `README.md` defaults table gains the "Project files" row;
  `docs/configuration.md` lists `CUCODE_PROJECT_DOCS`;
  `docs/development.md` smoke list gains `resume-empty-smoke.ts` and
  `projectdocs-smoke.ts` (both files exist).
- New `tests/projectdocs.test.ts` (106 lines) and `tests/projectdocs-smoke.ts`
  (140 lines) — untracked, both passing as of the last full run.

---

## D. Prefix-cache fixes (this session)

### The measurement that started it

One 5-hour cucode session against the local serve (1,322 requests, every one a
strict append, tools constant at 10, model never changed): 7 full re-reads of
250k-380k-token prompts, 5,320 s - 89 minutes, about 30% of the session - spent
re-reading 2,175,859 prompt tokens, and the engine agrees (`prefill 1022.94s …
1402.05 GiB of expert slabs uploaded … 1.37 GiB/s`). Each miss sat right after a
`compaction.summary_request` or `api.degrade` burst, and the request after each
miss hit again at ratio ~1.0: the client's prefix was byte-frozen, so what was
lost was the engine's parked KV state, not the prompt.

### The summarizer rides the live prompt - `src/plugins/contextCompaction.ts`

`compactMessages()` sent a conversation of its own: own system text, the older
turns flattened into one transcript message, `tools: []`. To a
conversation-parking engine that is a second identity - it takes a slot in a
pool sized for the one conversation the agent thread keeps re-parking, evicts
the parked checkpoint, and the next live turn re-prefills from token 0 (engine:
`parked 58944 tokens … 576.2 MiB` then `used=8085/8192 MiB`, `evictions`
climbing 0 -> 23 across the session).

The notes request now rides the live conversation the way `refineSessionTitle`
already does: same config object, same frozen head, `messages.slice(0, start)`
(a byte-identical prefix of the live prompt), the live tool definitions, and the
ask appended as one user turn. Callers hand over the tool set - `turn.ts` and
`/compact` pass `allToolDefinitions(mode, cucodeMode)`, and `web.ts` reads it
from a new `sessionTools(st)` helper so the turn and its compaction send the
identical list by construction.

Two faults fixed on the way:
- A surface that supplied its own `user` wording (persona chat) replaced the
  whole ask, transcript included, so its summarizer was told to read a
  transcript that was never sent. The history now always lands at the end.
- The summarizer's thinking bounds lived in a copied config, which restarts the
  replay-degrade ladder and the pinned reasoning-field lookup at level 0 - a
  different wire shape from the parked conversation, i.e. the same cache miss,
  moved. `streamChat` takes per-call `thinkingLevel` / `maxReasoningChars`
  (`src/api.ts`) and the live config object now goes to the provider untouched.

### Reasoning replay follows the model - `src/modelProfiles.ts`, `src/main.ts`

`applyProfile` forced `reasoningInContext: false` for DS4 and never restored
`true`, so a config that had once touched a DS4 card kept replay off for every
model after it, and every later turn re-read the whole previous thinking reply.
The rule is two-way now (`false` for the DS4 family only; a profile's own `set`
value always wins), and `syncReasoningReplay()` heals a config that already
settled on the value at startup, on a provider probe and after a settings
reload - announcing and logging what it changed.

### Engine budget - `C:\Apps\strata\terminal\strata-nemochonk-ultra-uncensored.json`

That is the serve the investigated session ran on, and it carried no explicit
cache flag at all, so the engine sized the pool itself and capped it at 8192
(`serve: auto conversation cache = 8192 MiB (free RAM 25.2 GiB)`). Added
`--conversation-cache-mib 12288` and `--conversation-cache-min-tokens 4096`
(Control's own default for that flag is 1024, which a 1,525-token side request
walks straight through); the engine's own free-RAM floor gate and the 32 GiB
SSD tier behind the pool still bound what actually parks. The file carries a
`_conversation_cache_2026-12-31` note with the measurements and has a
`.bak-convcache-2026-12-31`. It needs the serve restarted to take effect.

`strata-iq3_s-hip-abliterated-yarn2.json` - the config answering 8080 *now* -
was left alone: its pool is already hand-tuned against the expert-cache arena
(its own `_kv` and `_tuning` notes trade the same gigabytes back and forth), and
the session under investigation never ran on it.

### Tests

`tests/chat-compaction.test.ts` +2 (the ride shape; a surface's own prompts
still get the history). `tests/model-profiles.test.ts` +2 (replay follows the
family; the heal). Full suite 871 pass / 0 fail, `bun run typecheck` clean.

## Commit-split suggestion (nothing committed yet)

1. `fix(tui): hold escape sequences split across stdin chunks` — keys.ts,
   main.ts (escFrag only), keys.test.ts.
2. `fix(menu): keep the open config menu on top of the start screen` —
   dispatch.ts.
3. `fix(tools): break the tools→ui import cycle behind a TDZ crash` —
   tools.ts, text.ts, ui.ts (displayToolArguments moves only).
4. `test(menu): rebuild menu-extras smoke on functional assertions` —
   menu-extras-smoke.ts.
5. `feat(profiles): document thinking levels and browse them from /thinking`
   — profiles/qwen38-next.json, modelProfiles.ts, input.ts, composer.ts,
   ui.ts, commands.ts, the four test files.
6. `feat(docs): auto-ingest AGENTS.md / HANDOVER.md project files` — all of C.
7. `fix(compaction): ride the live prompt so the engine keeps its parked prefix`
   — api.ts (per-call thinking bounds), plugins/contextCompaction.ts,
   plugins/web.ts, turn.ts, surfaces.ts, modelProfiles.ts + main.ts (the
   reasoning-replay heal), the two test files, the two docs pages.

## Regression gate resolution

The two former `api-degrade` failures were environment-sensitive: their fixture
inherited the saved workspace's `reasoningInContext: false`, skipping the
thinking-channel degrade rung. `tests/api-degrade.test.ts` now pins that option
in its fixture, so the default full suite passes without an environment override.
