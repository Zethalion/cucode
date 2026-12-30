# Project instruction files

cucode looks for two markdown files in the workspace root at start and picks
them up automatically — no command, no import step:

| File | Role | How the model treats it |
| ---- | ---- | ----------------------- |
| `AGENTS.md` | the **rules** file | Restrictive/permissive guidance for this workspace ("follow these rules"). Binding: when a rule blocks what was asked, the model says so instead of working around it silently. |
| `HANDOVER.md` | the **work** file | Living task state for multi-session work — not rules. The model treats it as the current picture, updates it along the way when the picture changes (decisions, progress, state, pending steps) with `write_file`/`edit_file`, and brings it to a clean handover state before ending a session on a long task. |

Both files are capped at 12,000 characters each; a longer file is cut with a
visible `[...truncated]` notice. Missing or empty files simply skip. The
framing text (which file is rules, which is work) is added by cucode; the file
content rides verbatim.

## Where the files enter the prompt

Prompt-cache rules decide the route, exactly like every other prompt input:

- **A fresh session** (no user turn sent yet) gets both files **in the system
  head**, ingested before the first prompt ships — the same window
  thinking-level detection uses. The first request on the wire carries them in
  the system message, ahead of the user message.
- **A running conversation** has a frozen head (rewriting it would invalidate
  the provider's whole KV prefix). When `AGENTS.md` or `HANDOVER.md` changes
  mid-session, the current state of both files rides to the model as a
  **system message appended at the end of the conversation** instead — added
  only at the tail, never disturbing the cached prefix. The note is replaced,
  never stacked: one edit to `HANDOVER.md` between turns updates the single
  tail note; deleting the files drops it.

The change check is a per-tab content snapshot refreshed at every prompt
submit and turn start, so an edit made outside cucode is picked up on the next
turn without any command.

## Scope and switches

- **Code mode only.** Persona chat surfaces keep their own prompt and never
  ingest project files.
- **Config menu → Prompt tab → `Project docs`** (on by default) toggles the
  feature; saving mid-session takes effect through the normal prompt-rebuild
  rules (head while fresh, tail once started).
- **`CUCODE_PROJECT_DOCS=off`** overrides for one run without touching either
  settings file, like the other environment switches.

## Subagents

A delegated worker gets the `AGENTS.md` rules in its brief too (capped harder
at 4,000 characters): rules bound what counts as an answer even for a
read-only reader. `HANDOVER.md` stays out of worker briefs — workers cannot
write, and the work file belongs to the conversation that edits.

## Test coverage

- `tests/projectdocs.test.ts` — discovery, framing, caps, snapshot change
  detection, tail-note replace/drop semantics.
- `tests/projectdocs-smoke.ts` — live wire proof of both routes: fresh session
  carries the files in the system head before the user message; a mid-session
  `HANDOVER.md` edit leaves the head byte-identical and arrives as exactly one
  tail system note.
