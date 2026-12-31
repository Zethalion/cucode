# Subagents: delegating work to keep this conversation lean

Design notes for the layer that uses the provider capacity cucode now detects
(`src/plugins/capacity.ts` → `detectBatchCapability`, surfaced by `telemetry.ts` as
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

Built in `src/subagents.ts`, called by the `subagent` tool in `src/tools.ts`.

- **Task, not history.** The worker's whole conversation is its own system brief
  plus the brief it was sent: four messages on its first follow-up request, and
  none of this conversation's history. A test asserts exactly that, because it
  is the point of the layer.
- **A reader's tool set.** `read_file`, `glob`, `grep`, `shell`. The allowlist is
  enforced in the runner that executes the worker's calls, not only in the list
  it is shown, so a hallucinated `write_file` comes back as a refusal instead of
  touching the repo. Plan mode is not the guard: it counts `shell` as a write,
  and a worker that cannot run `rg` or `bun test` is a worker that cannot finish.
- **No user surface.** No `ask_user` (no popup in a headless run), no `remember`,
  no `skill`, and no `subagent` - one level deep, always, so a fan-out cannot
  nest into a storm.
- **Hard budgets.** Twelve tool rounds by default, twenty-four at most; the
  report is capped (6 000 characters by default). A worker that runs out of
  rounds returns what it has, with the shortfall named, rather than being cut
  off mid-sentence.
- **The provider's limit, enforced.** A semaphore in `subagents.ts` takes one
  slot per worker and queues the rest, sized by `workerBudget()` - the slots the
  server states, minus this thread. Two workers asked for on a two-slot server
  run one at a time; the test watches the fake server's own concurrency counter
  to prove it.

## Cost math, before it is turned on

Delegation moves work, it does not make it free. A worker pays its own prefill
per step, and the main thread pays its own prompt once more when the report
lands. So delegation wins when

  (tokens the reading would have added to the main prompt) × (steps left in the
  session)  >  (worker prompt + worker steps) + report tokens

which is the usual case for search-and-report tasks and the wrong case for one
quick read. The tool description states this so the model delegates reading, not
thinking.

The measured price on this machine's MoE is worth stating plainly: with
`--batch 2`, one conversation alone decoded at 36.5 tok/s, while two together
each ran at 8-9 tok/s. The second slot also cost 1 563 expert-cache slots. Two
conversations finish sooner than one after the other; neither finishes fast.

## Cancelling

Esc aborts the worker's stream through the same signal the main thread uses, and
a queued worker gives up waiting rather than starting late into a dead turn. On
an engine that resets its slot on cancellation (the Glimmer log line "KV cache
invalidated by previous cancellation; start from pos0=0") delegation is already
`off`, so there is nothing to reset.

Closing the worker's tab with its × is the user's own cancel: it aborts that one
worker (the delegation still waits for its report, and the tool answers in words
that the tab was closed), while the rest of the turn keeps working.

## Watching a worker: the yellow tab

A delegation used to be invisible - the main thread simply waited. Now every
worker is a subtask the user can open, exactly like a background shell:

- **A tab, in yellow.** While a worker runs (or after it finished, if the user
  opened it), the session's subtask strip carries a tab labelled with the brief's
  opening words. It is painted on the 226 yellow band with a dark glyph - the one
  colour the strip uses for nothing else - so a delegated conversation is
  unmistakable next to the gray session tabs and the `$` shell subtasks. Running
  workers spin; finished ones sit still with a static `w` until closed. In the
  extended session view the tab sits on the second bar after Chat and Stats,
  beside that session's shell subtasks; in legacy mode it joins the top strip.
- **Its own pane.** Clicking the tab replaces the transcript with the worker's
  session: the header (rounds used, tool calls, elapsed time), the brief it was
  handed, what it said each round, and a capped excerpt (1 200 characters) of
  every tool result it read. The pane is synthetic - nothing of it enters the
  conversation or the session log - and Esc or a session tab returns to the chat.
- **The same lifecycle as a shell subtask.** A worker nobody opened retires its
  tab once the report has landed; an opened one stays until the user closes it,
  and closing a session tab stops its workers with its shells.

The plumbing is `SubagentWorker` in `src/subagents.ts` (the live record: steps,
tool calls, capped log, cancel hook) plus the `SubagentHooks` callbacks the `subagent`
tool accepts in `src/tools.ts`; the TUI's turn loop installs them, and `turn.ts`
owns the `workerJobs` registry, the tab focus/kill handlers, and the pane data in
`render.ts`. Shell jobs and workers count their ids separately, so a tab's pane
remembers which registry its id belongs to (`jobViewKind`).

`tests/subagent-tab-smoke.ts` drives it end to end against a two-slot fake
server: yellow band on the second bar, click opens the pane, the report shows up
inside it, and the watched tab survives the finish. `tests/header-tabs.test.ts`
pins the rendering and the column math.

## What is built, and what is not

Built: capacity detection and the gate (`src/plugins/capacity.ts`), the worker runner and
its semaphore (`src/subagents.ts`), the `subagent` tool (`src/tools.ts`), the
rule that the tool is only *offered* when a slot exists - a model that is never
shown a tool cannot call it - and the live view: the yellow worker tab, its pane,
and its cancel.

Not built:

1. The one-line monitor strip: workers get a tab and a pane, but they do not yet
   appear in the compact strip that shows background shell jobs above the input.
2. Accounting: worker tokens are not yet folded into the session totals, and
   `/context` does not show the provider's slot count even though both are
   detected and saved.
3. A batch form that fans out several briefs at once up to `workerBudget()`.
4. The report contract as structure: today it is prose with a character cap; the
   fixed shape (findings, evidence lines, what it could not determine) is asked
   for in the brief, not validated.

`delegationMode()` and `workerBudget()` are the only provider knowledge the
runner needs; everything else is the same machinery the main thread already
uses.
