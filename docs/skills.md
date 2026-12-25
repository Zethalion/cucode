# Skills

Skills are reusable instruction packs that live on disk as Markdown files.
A session **never reads a skill body at startup**: the system prompt carries
only a compact index, each skill's name and one-line description. The model
pulls the full body on demand with the `skill` tool when a task clearly matches,
or the user can load it directly with `/skill:<name>`.

## Where skills live

Two roots are scanned at session start (and whenever the config menu opens):

```text
~/.cucode/skills/<name>/SKILL.md     global: offered in every workspace
<cwd>/.cucode/skills/<name>/SKILL.md  workspace: this project only
```

A flat `<name>.md` directly under a root works too. When a workspace skill
has the same name as a global one, the workspace version wins.

## File format

Optional frontmatter names the skill and tells the model when to load it:

```markdown
---
name: PDF report
description: house style for generating PDF reports
---

# PDF report

Always embed the logo top-right, use 11pt body text, ...
```

Without frontmatter the name comes from the folder/file and the description
from the first prose line of the body. Everything below the frontmatter is
the body, instructions the model follows after loading the skill.

## The three indexes

Each skill has one of three states, and the system prompt keeps one compact
index per state:

| State | Index | Meaning |
| ----- | ----- | ------- |
| `enabled` | Available skills | Offered to the model; loaded with the `skill` tool when a task matches |
| `dormant` | Dormant skills | Installed but idle; loaded only when the user asks for it by name |
| `disabled` | Disabled skills | Listed for awareness (name only); the `skill` tool refuses them |

New skills start as `enabled`. The index rides in the frozen system-prompt
head like the memory block: state changes take effect on the next session,
after a compaction, or right after saving the config menu (which rewrites
the system message anyway).

## Managing skills

The `ESC` config menu has a **Skills** submenu:

- **Skills index** (`on` / `off`), master switch for the injection; off
  also makes the `skill` tool refuse to load anything.
- **Skills home / Skills ws**, read-only rows showing the two scan folders.
- One row per discovered skill, labelled with its name: `Space` or a click
  cycles `enabled → dormant → disabled`; `Enter` saves. The hint strip
  shows the skill's description and what each state means. Rows are rebuilt
  every time the menu opens, so adding a file on disk is picked up
  immediately; deleting a skill also drops its saved state.

## The `/skill:` command

The terminal also lets you load a skill directly into the active conversation:

```text
/skill:PDF report
```

Type `/skill:` and press **Tab** to cycle through discovered skill names; type a
prefix after the colon to narrow the matches. Repeated Tabs cycle the matches,
and Enter loads the selected skill. The body is added to the conversation as a
collapsed skill result and is included in the next model request. Disabled
skills are refused, dormant skills load with their usual note, and switching the
Skills index off disables the command too.

## The `skill` tool

```text
skill { "name": "PDF report" }
```

Returns the skill body (frontmatter stripped, prefixed with its path).
Disabled skills are refused with a note, dormant loads carry an idle note,
and an unknown name answers with the list of indexed skills. Like the
memory tools it is internal machinery: the model loads silently and just
follows the instructions.

## Environment override

`CUCODE_SKILLS=off` disables the index (and tool loads) regardless of the
saved config, see [Configuration](configuration.md).
