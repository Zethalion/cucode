# Subagents: delegating work to keep this conversation lean

Design notes for the layer that uses the provider capability cucode now detects
(`src/provider.ts` → `detectBatchCapability`, surfaced by `telemetry.ts` as
`delegationMode()` and `delegationSlots()`).

## The problem delegation solves

Every tool result the main thread reads stays in its prompt for the rest of the
session. A single "where is this handled?" task can cost thirty tool results -
grep output, file reads, a scrollback of command output - and from then on every
step pays for all of it. On an engine that re-reads its prompt each step (the
Glimmer case measured on 2026-12-24), that cost is not one-off: it is paid again
per step, forever.

A subagent is a separate conversation with its own context, given one bounded
task, that reports back a short answer. The reading happens over there; only the
report comes here.

## The gate: two numbers, not one

Delegation is only cheap when the server can hold more than one conversation
without forgetting the first. Both numbers come from scanning the running
server — its capacity endpoints, and its own busy-slot report while requests are
in flight. A launch setting, a config file or a model card is never consulted:
the server's answer is the spec. Detected at startup and on provider change:

| Detected | Meaning | Mode |
| --- | --- | --- |
| decodes 2+ at once | true batch: a worker runs beside this conversation | `batch` |
| decodes 1, parks 2+ caches | this conversation's cache is parked while a worker runs, then restored without a re-read | `handoff` |
| decodes 1, parks nothing | a second request displaces this conversation's cache | `off` |

Measured on the two engines on this machine, 2026-12-24:

- Qwen serve: `/props` declares `total_slots: 1`, `/slots` lists one entry, and
  with two conversations sent together the server never reported more than one
  slot processing — `live.active` peaked at 1, and the pair came back at 2.0 s
  and 1.1 s, which is a queue, not a batch. `/metrics` states four parked
  conversation caches → `handoff`. Workers run one at a time, and the main
  thread loses nothing.
- Glimmer serve: one decode slot, nothing parked → `off`. Delegating there
  makes the next turn re-read the whole prompt, which costs more than the work
  saved.

A declared single slot is not taken at its word — it is confirmed by watching
the server's own slot state under load, because an endpoint can describe a
narrower view than the engine behind it. Timing alone was tried first and is not
trustworthy: the same serve measured as three concurrent, then as one, seconds
apart, because a one-token request measures prefill pipelining rather than slot
concurrency.

Handing out slots leaves one for the main thread: a four-slot server offers
three, `handoff` offers exactly one at a time.

## What a worker gets, and what it owes

- **Task, not history.** A one-paragraph brief plus the paths it may touch. It
  does not inherit this conversation, which is the whole point.
- **Read-mostly permissions.** `glob`, `grep`, `read_file`, and shell commands
  that do not write, by default. A task that must write says so and is limited
  to the paths named in its brief.
- **No user surface.** It cannot ask a question (`ask_user` has no popup in a
  headless session), cannot save to memory, and cannot delegate further - one
  level deep, always, so a fan-out cannot nest into a storm.
- **Hard budgets.** A step cap, a tool-call cap and a token ceiling, all lower
  than the main thread's. A worker that hits one returns what it has with the
  shortfall named, rather than being truncated mid-sentence.
- **A fixed report shape.** Findings, the evidence lines that back them (path
  and line for each claim), files it changed, and what it could not determine.
  The main thread reads the report and nothing else, so the report is capped in
  characters and the evidence is the part that must survive cutting.

## Cost math, before it is turned on

Delegation moves work, it does not make it free. A worker pays its own prefill
per step, and the main thread pays its own prompt once more when the report
lands. So delegation wins when

  (tokens the reading would have added to the main prompt) × (steps left in the
  session)  >  (worker prompt + worker steps) + report tokens

which is the usual case for search-and-report tasks and the wrong case for one
quick read. The tool description states this so the model delegates reading, not
thinking, and the stats view shows worker tokens separately so the trade is
visible rather than assumed.

## Cancelling

Esc stops the workers along with the main thread. On a `handoff` server a stop
mid-worker is harmless - the main conversation is parked, not lost. On an engine
that resets its slot on cancellation (the Glimmer log line "KV cache invalidated
by previous cancellation; start from pos0=0") delegation is already `off`, so
there is nothing to reset.

## Build order

1. The runner: a headless session with its own message list, the existing turn
   loop, and a restricted tool set. Reuse the tab machinery, minus the terminal.
2. The report contract: a fixed shape, length-capped, evidence-first.
3. The tool: `delegate` with a task, the paths in scope, and a batch form that
   fans out several tasks at once up to `delegationSlots()`.
4. The live view: one line per worker in the strip already used for background
   shell jobs - task, step count, tokens, state.
5. Accounting: worker tokens folded into the session totals and shown apart, so
   a delegation that does not pay for itself is visible.

`delegationMode()` and `delegationSlots()` are the only provider knowledge the
runner needs; everything else is the same machinery the main thread already
uses.
