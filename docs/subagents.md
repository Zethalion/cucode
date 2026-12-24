# Subagents: delegating work to keep this conversation lean

Design notes for the layer that uses the provider capacity cucode now detects
(`src/capacity.ts` → `detectBatchCapability`, surfaced by `telemetry.ts` as
`delegationMode()` and `delegationSlots()`, with `workerBudget()` as the ceiling
a pool sizes itself by).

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

## The gate: the provider's slot count, and nothing else

Delegation needs a place to put a second conversation, and the provider states
how many places it has. Two or more decoded at once opens the door; one keeps it
shut. Parked caches do not open it. The number comes from scanning the running
server — its capacity endpoints, and its own busy-slot report while requests are
in flight. A launch setting, a config file or a model card is never consulted:
the server's answer is the spec. Detected at startup and on provider change.

| Detected | Meaning | Mode | Workers |
| --- | --- | --- | --- |
| decodes 2+ at once | a worker shares the engine with this conversation | `batch` | parallel − 1 |
| decodes 1, whatever it parks | no place for a second conversation right now | `off` | 0 |

Measured on this machine's engines, 2026-12-24:

- Qwen serve started with `--batch 2`: `/props` declares `total_slots: 1` and
  `/slots` lists one entry, while `/metrics` states `batch_slots: 2` — and the
  engine's own log said *"batch windows of up to 2 sequences"*. The engine's
  field wins, because the endpoint's count is the HTTP server's view, not the
  engine's. → `batch`, one worker.
- The same serve without `--batch`: one decode slot and four parked conversation
  caches. Two conversations sent together came back at 26.6 s and 32.0 s,
  against 7.0 s for one alone — they shared the single slot in turn. → `off`.
  The park saves the re-read afterwards; it makes no room now.
- Glimmer serve: one decode slot, nothing parked → `off`. Delegating there makes
  the next turn re-read the whole prompt, which costs more than the work saved.

A stated single slot is still watched under load before it is allowed to close
the door, because an endpoint can report a narrower view than the engine behind
it. Timing alone was tried first and is not trustworthy: the same serve measured
as three concurrent, then as one, seconds apart, because a one-token request
measures prefill pipelining rather than slot concurrency. When a stated "1" is
overturned the count becomes 2 and no further — the watch proves that more than
one runs at once, it does not count them.

What the provider gives is what gets spent: one slot stays with this thread, so a
four-slot server offers three workers and a two-slot server offers exactly one.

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
