# Context and compaction

## How a turn works

1. The user submits a prompt (or a queued message is released).
2. `@path` attachments are read synchronously and injected into the user message.
3. `runTurn` compacts the context if it passed the trigger, then calls
   `streamChat`.
4. Assistant content and tool calls are streamed into the transcript.
5. Tool results are appended as `tool` messages.
6. The loop continues until the model returns no tool calls, or a guard stops it.

The model is asked to use tools, but it may also answer directly.

## The system message

`messages[0]` is rebuilt by `applySystemPrompt()` from two parts:

```text
config.systemPrompt  +  the cross-session memory block
```

The memory block is capped by `memoryMaxChars`; `/memory off` removes it and
leaves the configured prompt alone. Because compaction always keeps
`messages[0]`, both the prompt and the memory survive summarization.

## Reasoning policy

Reasoning is shown while the model streams, but by default it is **not** included
in the context sent back to the provider.

```text
/reasoning include   # keep reasoning in future context
/reasoning exclude   # omit reasoning from context (default)
/think show          # display reasoning in the transcript (code mode)
/think hide          # hide reasoning entries
```

`/think` moves the knob of whichever surface you are standing in: code mode
changes `showReasoning`, chat mode changes `chatShowReasoning`, which starts
hidden because a persona's answer is meant to read like a person's.

## Automatic compaction

Automatic compaction fires once the estimated context passes the **trigger**.

Compaction is owned by the built-in `context-compaction` plugin: its service,
`/compact`, `/compactcfg` and the config menu's Compaction rows all vanish when
the plugin is disabled (see [Plugins](plugins.md)).
With the shipped defaults the trigger is exactly `compactTriggerPercent`% (80)
of `maxContext`, at any window size: a 524k window compacts at 419,430 tokens
and really does leave the configured 20% of headroom over. The one thing that
can move the edge is `contextReserve` — the reply budget is always held back,
so on a window where the percent would leave less than that, the reserve sets
the edge instead. An absolute `compactTriggerTokens` pin (> 0, e.g. a model
profile pinning a measured quantization wall) replaces the percent rule
entirely. The gate is checked before each provider request and again at turn
end, so a final answer that pushes the context past the trigger is compacted
immediately instead of waiting for the next prompt. When the fire point is
passed, cucode summarizes the older turns
and keeps the most recent `compactKeepTokens` tokens. The notes request rides
the conversation it is compacting: the same frozen system head, the same tool
definitions, the older turns as real messages, and the ask appended as one more
user turn. A local engine parks a KV checkpoint per conversation in a bounded
RAM pool, and that shape is the only one under which the parked prefix is still
readable — a summarizer prompt of its own (own system text, a flattened
transcript, no tools) tokenizes as a second conversation, takes a slot of its
own, evicts the parked checkpoint, and the next live turn re-reads its whole
prompt. A caller that cannot supply the live tool set still gets a flattened
transcript: capped so that request fits the very window being
compacted for (the trigger in tokens, at roughly four characters each): its
newest turns are kept, each message clipped if it is a huge tool dump, and the
model is told how many older turns were elided. The summary is written
as handoff notes for the next session of the same work — task, decisions
(including rejections and why), files changed with commit hashes, current
state with exact error text, pending work, and traps — dense over brief, with
paths, identifiers, commands, and numbers kept verbatim. Thinking quoted in
`[reasoning]` blocks inside the summarized turns is mined for decisions,
state, and traps rather than dropped as chatter. The notes are added as a
system message.

With `compactShowSummary` on (the default), the generated summary is also shown
in the chat as a collapsible **compaction** box (cyan edge bar), click it to
read the full recap and audit what the model now remembers. With it off, only
the token-count notice appears; the model receives the summary either way.

Use `/compact` to compact immediately, and `/compact restore` to put the
conversation back the way it was before the last compaction cut it. The
settings are edited in the `ESC` config menu, and `/compactcfg` accesses them
directly:

```text
/compactcfg show
/compactcfg trigger 80
/compactcfg keep 8192
/compactcfg instr "Keep the current task direction, decisions, file paths, commands, and important facts."
/compactcfg summary on|off
```

Before a compaction cuts, the session is copied to
`~/.cucode/sessions/<id>.precompact.json`; that copy is what `/compact restore`
reads back, because the transcript log keeps the visible rows of a compacted
conversation while the model's own history is gone, and a resume would
otherwise write the shrunken window as the permanent session.

The summarizer request is bounded in shape, not in wall-clock time: thinking is
disabled for it and its reasoning channel is capped. Both bounds are per call
(`streamChat` options) rather than a copied config: the replay-degrade ladder
and the pinned reasoning-field name are remembered per config object, so a copy
restarts the ladder at level 0 and sends a different wire shape from the
conversation the engine just parked — a second conversation, which is the cache
miss the ride exists to avoid. Neither bound moves the cached prefix:
`enable_thinking` is a chat template kwarg on the generation prompt at the very
tail, and the reasoning cap is a client-side watchdog that never reaches the
wire. There is no timeout
aborting a slow summarizer. A manual abort or provider refusal lands in the
no-summary fallback cut below, so compaction still shrinks the context below
the trigger instead of leaving the session stuck at the fire point with no
compaction report.

If the summarization call fails, compaction no longer deletes on its own
authority. The cut is bounded by the larger of the trigger and
`compactKeepTokens` — a keep request bigger than the trigger is honored rather
than shaved to the trigger and re-compacted one step later — and every turn it
does remove is replaced by a system note naming how many turns went and why the
model can no longer see them. When the window already fits that budget, a failed
summary changes nothing at all. The notice in chat says which of these happened
and names the failure, and a dead summarizer is asked once per turn instead of
once per step. `ESC` does nothing during a manual compaction except report the
state.

Token accounting comes from the provider's `usage.total_tokens` when available,
otherwise from a local estimate.

## DSML leak guard

Model output can contain leaked DeepSeek delimiter fragments such as:

```text
<|DSML|>
< | DSML | >
<|DSML|function_calls>
</|DSML|invoke>
```

`src/dsml.ts` detects and strips these variants, including fullwidth bars
(`<｜DSML｜>`). The API client sanitizes `content`, `reasoning_content`, and tool
arguments before they are sent back to the model, and the UI also strips them
during rendering. If any tags are detected, cucode reports in the transcript
that tool-call markup leaked into model text and how many fragments were
stripped.

This machinery is scoped to the DeepSeek dialect: it runs only for engines
whose model profile opts in with `dsml: true` (currently the DS4 family).
Native-translation engines and unknown model names keep their streams
untouched - DSML is a DeepSeek failure mode, and scraping it off foreign
markup measurably ate real output. A new DeepSeek-dialect serve opts in by
setting `dsml: true` on its profile.

The same module extracts DSML-shaped tool calls when the provider emits them as
text instead of structured `tool_calls`. The parser supports the common
invoke/parameter shape and plain JSON inside invoke blocks, but not every
possible provider tag variant.

## Leaked thinking channel

Some local templates (measured: Qwen3.8 Flash Next) leak a second thinking
pass into the visible channel: out-loud prose, a line reading `[reasoning]`,
then monologue, often closed by a garbled marker, a raw stop token, or
nothing at all. The monologue is genuine thinking, so it is re-routed, not
deleted. `ThinkingRouter` in `src/api.ts` switches content deltas to the
think channel the moment an open-marker line is confirmed, so the monologue
shows up in the think box as it is generated instead of flashing in the
answer and moving when the turn ends; `foldLeakedThinking` then repeats the
same fold over the whole stream at finalize, so the stored result is correct
even when the live pass mis-parses a chunk boundary. The markers themselves
are channel wiring and never survive into either section, in any spelling.
Complete tool-call draft blocks inside the monologue are stripped at
finalize too, even for engines whose DSML wire filter is off — whole closed
blocks only, so none of the tail-swallowing that motivates the opt-in can
happen — while wire-on engines get the same drafts swallowed live.
The think box itself follows `/think show|hide`.

## Retries

HTTP 429 and 5xx responses are retried up to `maxRetries` times with a short
backoff. `/retries <n>` sets the count; `0` disables retrying.
