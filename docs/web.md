# Web UI

`cucode web` runs the same agent as the terminal, but in your browser instead
of the TUI. Same config file, same sessions, same commands, same colours.

```sh
cucode web            # serve on 13370 and open your browser
cucode web 9000       # serve on a different port
cucode web --no-open  # serve without launching a browser tab
```

The server keeps running in the terminal it was started from; `Ctrl+C` stops
it. `bun run web` does the same thing from a source checkout, and
`CUCODE_WEB_PORT` sets the default port without a CLI argument.

## What you get

- The transcript rendered in the exact TUI palette (magenta brand, navy
  panel, cyan prompts on the same `#0c0c0c` background), two-column channel
  lines included.
- Token-by-token streaming of reasoning and answers over server-sent events;
  every browser tab attached to the server sees the same live turn.
- A composer for prompts and slash commands: `/new`, `/clear`, `/sessions`,
  `/resume <id>`, `/undo`, `/compact`, `/abort`, `/help`. `/undo` rolls the
  conversation back one turn and refills the composer with the undone prompt,
  exactly like the TUI. Buttons that make no sense mid-turn grey out, and a
  rejected action flashes its reason in the hint line.
- A sessions sidebar (click to resume) and a config panel. The panel reads and
  writes `~/.cucode/config.json` directly. Secret-ish fields (the API key)
  come back masked: the browser never sees the stored value, and leaving the
  mask untouched keeps it.
- A context meter in the header and an abort button for the running turn.

## How it syncs with the terminal

Both surfaces treat `~/.cucode/config.json` as the source of truth:

- The web server re-reads it on every save (yours or the terminal's) and
  rebroadcasts header state to open tabs.
- The terminal watches the same file while it runs and adopts external edits
  within a couple of seconds. An edit that lands mid-turn is applied right
  after the turn settles, so the prompt a provider is answering never
  changes under its feet. You get an `info` line in the transcript when a
  silent reload changes something real.

Edits are last-write-wins per field, so avoid flipping the same toggle in two
surfaces at the same instant.

## Notes

- The server binds `127.0.0.1` only: it is a local tool, not a hosted page.
- Aborting a turn keeps the partial output, same as `Esc` in the TUI.
- Tool calls run under the same guardrails the terminal enforces, with one
  difference: the browser has nobody at a keyboard to answer the workspace
  boundary prompt, so a write outside the folder cucode was called for is
  refused there with the reason (the model retries inside the workspace). Run
  `/outside allow` in the TUI, or set it in `config.json`, when the web session
  should write outside.
- The web session is a normal saved session (named `web <timestamp>`): it
  shows up in `/resume` on both surfaces and survives restarts.
