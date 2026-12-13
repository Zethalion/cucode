# Sessions and session logs

Each launch starts a new session with a UUID and a default timestamp name.

## Snapshots

```text
~/.cucode/sessions/<id>.json
```

A snapshot includes messages, transcript entries, prompt history, queue, token
usage, model, and provider metadata. Snapshots are written when the session
starts, after every turn, and whenever a command changes the session — `/save`,
`/clear`, `/new`, `/resume`, a rename, a memory write, or a config reload.
`/quit` itself does not write one, but the last turn already did.

## Per-session logs

```text
~/.cucode/sessions/<id>.log
```

Session logs record prompts, attachments, tool activity, compaction, queue
events, and saves — the same events as the global action log, scoped to one
session. See [Logging](logging.md) for the global log.

## Commands

```text
/sessions                 list saved sessions
/resume [id|name|last]    resume a session; default is the latest
/new [name]               start a new session
/save                     save the current session
/session                  show the current session
/session name <name>      rename the current session
/session log [n]          show the latest n log lines
/session path             show snapshot and log paths
```

## Resume behaviour

Resume refuses while a turn is streaming or compacting. It restores the saved
messages, transcript, history, and queue, then saves the session again.

The restored system message is **replaced** with a freshly built one, so a
resumed session sees the current [cross-session memory](memory.md) store rather
than the snapshot from when it was saved.

`/new` starts a fresh conversation but keeps the process, the config, and the
memory store. `/clear` resets the conversation of the current session and drops
the queue; the snapshot on disk is overwritten.

## Naming

Session names are free text and are used for lookup: `/resume` matches an exact
id, an exact name, or a prefix of either. Ambiguous matches list the candidates
instead of guessing.
