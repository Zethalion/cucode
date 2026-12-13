# Tools and files

## Available tools

| Tool | Description |
| ---- | ----------- |
| `read_file` | Read a text file with numbered lines |
| `write_file` | Write a full file, creating parent directories |
| `edit_file` | Replace an exact snippet without rewriting the whole file |
| `list_dir` | List files and folders |
| `glob` | Find files matching a glob pattern |
| `grep` | Search file contents with a regular expression |
| `shell` | Run a command through Git Bash or pwsh |
| `remember` | Save a fact, preference, or decision to the cross-session memory store |
| `recall` | Search the cross-session memory store |

`/tools` lists them inside the TUI.

## How tool calls run

Tool calls run in the current workspace. The harness sends tool results back as
`tool` messages and loops until the model returns a normal answer. Output is
capped by `maxToolOutputChars`, and the turn stops on repeated identical calls or
too many steps/tool calls — see [Guardrails](configuration.md#guardrails).

Paths outside the workspace are rejected unless `/outside allow` is set. The
memory tools are the exception: they address the sqlite store in `~/.cucode`, not
a workspace path.

## Shell

`shell` resolves to Git Bash by default, or pwsh with `/shell pwsh`. On Windows
`bash` always means the installed Git Bash, not WSL's
`C:\Windows\System32\bash.exe`.

Dangerous commands are confirmed even in `auto` mode; `/shellmode confirm` asks
before every command. Commands containing `allow-8080` or
`OPENCODE_ALLOW_8080_KILL=1` bypass the dangerous-command prompt.

## Attaching files with `@`

Prefix a path in the prompt to attach that file automatically:

```text
Explain @src/main.ts
Review @README.md and @package.json
Read @"my notes.md"
```

The file is read like the `read_file` tool, numbered and bounded by the tool
output limit, then injected into the user message. The transcript shows an
`Attached @...` line. Unreadable files produce an info message and a "Could not
read" block in the prompt; they do not crash the turn.

`@` parsing is word-boundary based, so paths with spaces should be quoted.

## The `@` match popup

Typing `@` opens a text-based popup in the terminal listing files that match the
partial path. Keep typing to narrow the list.

| Key | Action |
| --- | ------ |
| `↑` / `↓` | choose a match |
| `Enter` | insert the selected path and send the prompt |
| `Tab` | insert the selected path without sending |
| `Backspace` / `Delete` | update the query and the available matches |
| `ESC` | close the popup |

The file list is a workspace index built on first use and cached; `/reload`
rebuilds it.

## Collapsed file reads

`read_file` results and `@` attachment contents collapse into a box of up to 8
file lines. Click the box with the **left mouse button** to expand it, click
again to collapse. The collapsed footer reports how many lines are hidden.
