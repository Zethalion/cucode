# cucode

A small terminal coding harness written with **Bun** and **native TypeScript**.

It talks to an OpenAI-compatible chat API (default: a local llama.cpp server at
`http://127.0.0.1:8080/v1`) and gives the model three practical abilities:

- read files
- write files
- run commands with **Git Bash** or **pwsh**

The model name is configurable. The default is the local model exposed by the
provider on this machine:

```text
deepseek-v4.1-flash-uncensored-gsq-rco-iq2_xxs
```

## Run

```bash
bun install          # optional; there are no runtime dependencies
bun run start       # or: bun run src/main.ts
```

On Windows the `bash` tool always resolves to the installed **Git Bash**, not
WSL's `C:\Windows\System32\bash.exe`.

## Keys

| Key       | Action |
| --------- | ------ |
| `Enter`   | send the current prompt |
| `ESC`     | open / close the config menu |
| `Ctrl-C`  | interrupt a streaming reply; quit when idle |
| `Ctrl-D`  | quit |
| `Tab` / `↑` / `↓` | move between config fields |
| `Enter`   | save the config menu |

## Slash commands

Commands start with `/`:

```text
/help              show help
/quit, /exit       quit
/clear             reset the conversation
/config            open the config menu (same as ESC)
/model <name>      set the model
/url <url>         set the provider base URL
/key <key|clear>   set or clear the API key
/shell <bash|pwsh> set the tool shell
/maxctx <n>        set the maximum context size
/system <text>     set the system prompt
/status            show current settings
/tools             list available tools
```

## Bottom status row

The last terminal row always shows:

```text
<tok/s>  ·  ctx <used>/<max>  ·  <shell>  ·  <idle|streaming>
```

The token speed is measured while the model streams a reply. Context usage comes
from the provider's `usage.total_tokens` when available, otherwise from a local
estimate.

## Configuration

The config menu lets you edit:

- Provider URL
- API key (optional)
- Model
- Max context

Settings are saved to:

```text
~/.cucode/config.json
```

Environment variables override the saved file:

```text
CUCODE_PROVIDER_URL
CUCODE_API_KEY
CUCODE_MODEL
CUCODE_MAX_CONTEXT
CUCODE_SHELL
CUCODE_GIT_BASH
CUCODE_PWSH
```

## Tools

| Tool        | Description |
| ---------- | ----------- |
| `read_file` | Read a text file with numbered lines |
| `write_file` | Write a full file, creating parent directories |
| `list_dir`  | List files and folders |
| `shell`     | Run a command through Git Bash or pwsh |

Tool calls are executed in the current workspace. The harness sends the model's
tool results back as `tool` messages and loops until the model returns a normal
answer (up to 16 iterations).

## Project layout

```text
src/
  main.ts    terminal loop, config menu, slash commands, agent turn loop
  api.ts     streaming chat client, token estimation, DSML cleanup
  dsml.ts    detector/stripper for leaked <|DSML|> tag fragments
  tools.ts   tool schemas and execution
  shell.ts   Git Bash / pwsh resolution and command execution
  config.ts  config loading, env overrides, persistence
  ui.ts      screen rendering, status row, wrapping, ANSI colors
tests/
  smoke.ts         live provider smoke test
  tools-smoke.ts   tool smoke test
  ui-smoke.ts      mock-provider TUI integration test
  dsml.test.ts     DSML detector/stripper unit tests
  api-dsml.test.ts streaming API DSML cleanup test
```

## DSML leak guard

Model output can contain leaked DeepSeek delimiter fragments such as:

```text
<|DSML|>
< | DSML | >
<|DSML|function_calls>
</|DSML|invoke>
```

`src/dsml.ts` detects and strips these variants, including fullwidth bars
(`<｜DSML｜>`). The API sanitizes `content`, `reasoning_content`, and tool
arguments before they are sent back to the model, and the UI also strips them
during rendering. If any tags are detected, cucode logs the count.

## Notes

The API client assumes an OpenAI-compatible endpoint:

```text
<provider-url>/v1/chat/completions
```

It streams SSE chunks and supports `content`, `reasoning_content`, `tool_calls`,
and `usage`. If the provider returns plain JSON instead, the client falls back to
a non-streaming parse.
