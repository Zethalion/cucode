# Logging

Two logs are written next to the settings file in `~/.cucode`, plus a per-session
log inside the sessions directory.

## Action log (always on)

```text
~/.cucode/actions.log
```

It records prompts, file attachments, selected `@` files, tool calls and results,
compaction, queue activity, memory changes, and turn errors. Writing it does not
depend on any setting.

```text
/actions          show the latest entries
/actions path     show the log path
/actions clear    clear the action log
```

## Session logs

```text
~/.cucode/sessions/<id>.log
```

The same events, scoped to one session, so a resumed conversation keeps its own
trail. See [Sessions](sessions.md).

```text
/session log [n]  show the latest n lines of the current session
```

## Debug channels (opt-in)

```text
~/.cucode/debug.log
```

Debug events are written only when debugging is on and the channel is selected.

| Channel | Contents |
| ------- | -------- |
| `api` | request/response metadata |
| `stream` | streaming events |
| `tool` | tool calls, results, and cancellations |
| `compaction` | compaction triggers and summaries |
| `queue` | queued / recovered / processed prompts |
| `turn` | turn start and errors |
| `config` | debug-setting changes |
| `memory` | memory-store changes (add, note, set, pin, del, remember tool) |

```text
/debug on
/debug off
/debug channels api,tool,queue     # or: channels all
/debug channel tool on|off
/debug show
/debug clear
```

Environment overrides:

```text
CUCODE_DEBUG=1
CUCODE_DEBUG_CHANNELS=api,tool,queue
```

### Why a generation ended (the `api` channel)

Every response event carries the engine's own verdict as `finishReason`:

```text
finishReason: stop      the model finished its channel by itself
finishReason: length    a token cap cut it mid-word
finishReason: null      the provider never said (absence, never a guess)
```

Together with `loopAborted` (a guard stopped the stream) and `abortedByUser`
(Esc), this is the evidence line for the 'was the cut-off cucode or the
model?' question: a `stop` on text that ends mid-sentence means the model
moved on - its habit on these local serves - not that anything truncated it.

## Redaction

API keys and bearer tokens are stripped from logged output and from the
transcript, so a log can be shared without leaking the provider key.
