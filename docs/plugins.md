# Plugins

cucode has a built-in plugin framework: commands, tools, hooks, prompt blocks,
status segments, config-menu fields, compaction services and whole top-level
surfaces are contributions owned by plugins. Core modules read those
contributions through the registry instead of hard-coding features, so
disabling a plugin removes everything it added. Built-in plugins ship with the
source; external plugins live in folders on disk and are discovered at startup
and on reload.

## Built-in plugins

| Plugin id | Owns |
| ---------- | ----- |
| `persona-chat` | The `chat` surface: tool-free persona conversations, SOUL.md prompts, the persona chooser, chat commands, chat prompt/status readouts, chat memory and thinking config fields, and the `promptSubmit`/`assistantReply` memory hooks. |
| `context-compaction` | Automatic and manual compaction: the trigger and context guard, summarizer transcript budget, handoff notes and no-summary fallback, the compaction report and chat box, `/compact` and `/compactcfg`, and the config menu's Compaction rows. |

Both start enabled. Switching `persona-chat` off leaves cucode with only the
core `code` surface; persisted/live mode ids that pointed at `chat` normalize
back to `code`. Switching `context-compaction` off removes automatic compaction
and both compaction commands entirely — core turn code then never compacts.

## External plugin folders

Discovery reads two roots:

- **Global:** `~/.cucode/plugins` (or `CUCODE_PLUGIN_DIR`, or
  `$CUCODE_HOME/.cucode/plugins`)
- **Workspace:** `<this folder>/.cucode/plugins`

Each plugin is a folder holding `plugin.json` and an entry module. Workspace
plugins win over global ones with the same id. The manifest is minimal JSON:

```json
{
  "id": "echo",
  "name": "Echo Plugin",
  "version": "1.0.0",
  "description": "Adds an echo command and tool",
  "entry": "index.js",
  "defaultEnabled": true
}
```

`id` must match `^[a-z0-9][a-z0-9._-]*$`; `entry` defaults to `index.ts` and
must stay inside the plugin folder. The entry module exports `activate(ctx)`
(and optionally `manifest`; the manifest from the module wins where the two
disagree). A folder without a valid manifest, a missing entry, malformed JSON,
or a duplicate id records a plugin diagnostic instead of silently vanishing.

External plugins are loaded asynchronously at startup and redraw when they
land. Errors and `log(...)` calls land in the plugin error list, visible in
`/plugins` and as read-only diagnostics in the config menu's Plugins tab.

## Plugin contributions

`activate(ctx)` receives a `PluginContext`:

| Method | Contribution |
| ------- | -------------- |
| `registerCommand` | Slash command (`name`, `description`, optional `surfaces`, `handler(rest, state)`). Colon commands receive the colon-prefixed rest. Offered on the listed surfaces; omitting `surfaces` offers it everywhere. |
| `registerSurface` | A top-level `PluginSurface` (`id`, `label`, `description`, optional startup row, commands/help, tool policy/list, agent modes, chat mode, system prompt, memory store/namespace, reasoning knob, transcript view, title/compaction wording, status override, mode colour, enter/edit/restore/carry hooks, tool-unavailable message). Surfaces appear in the startup chooser, tabs, sessions and `/chat`/mode switching. |
| `registerHook` | A hook handler for one of `sessionStart`, `promptSubmit`, `assistantReply`, `turnStart`, `turnEnd`, `compaction`, `modeSwitch`, `configReload`, `shutdown`. Handlers receive a `PluginHookEvent` carrying the tab `state` when there is one plus payload fields. Errors are recorded as plugin errors; async handlers are allowed. |
| `registerTool` | A tool definition and executor, optionally limited to surfaces. It joins the request tool list and `runTool` runs it before the built-in switch, so plugin tools work in turns and direct tool calls alike. Tool executors receive `{ config, cwd, state?, mode?, cucodeMode? }`. |
| `registerPromptSection` | Extra text appended to the frozen system prompt (`id`, optional `surfaces`, `text(state, config)`). Sections are recomputed whenever the prompt is rebuilt. |
| `registerStatusSegment` | Extra plain segment appended to the status row (`id`, `text(state, config)`); empty text is omitted. |
| `registerConfigField` | A `MenuField` row inserted into a named config-menu group (e.g. `Compaction`, `Memory`, `Context`, or a plugin's own group). Plugin rows are validated on Enter and saved with the rest of the config. |
| `registerCompaction` | The compaction service (`triggerTokens`, `contextTokensGuard`, `compactMessages`, `report`). Core turn/commands consult the active service; disabling the owning plugin makes it undefined and automatic/manual compaction disappear. |
| `onDispose(callback)` | Cleanup run when the plugin is deactivated, switched off, reloaded or shutdown. |
| `log(message)` | Record a plugin diagnostic in the error list. |

Every contribution is tagged with the plugin's id. Deactivation removes every
tagged item — commands, surfaces, hooks, tools, prompt sections, status
segments, config fields and compaction services — then runs disposers.

## Hooks in core

Core fires the documented hooks at the relevant lifecycle points:

- `sessionStart`: restoring a saved session or starting a fresh one in a new tab.
- `promptSubmit`, `assistantReply`: user prompts and completed model replies
  (already used by chat memory).
- `turnStart`, `turnEnd`: entering a turn and settling it (including a compacted
  or interrupted tail).
- `compaction`: compaction plugin hooks around a compaction pass.
- `modeSwitch`: switching coding/chat surface or plan/build mode through the
  core helpers.
- `configReload`: `/reload`, disk-watch config reload and web config edits.
- `shutdown`: `quit` before process exit and plugin teardown.

`invokePluginHook` dispatches every active handler synchronously and catches
async failures, recording them instead of crashing the session.

## Plugin state and management

Plugin switches live in `config.json` as `pluginStates`, a map of plugin ids to
booleans. A plugin starts enabled when `pluginStates` has no entry (its manifest
`defaultEnabled`), so the map stores only explicit decisions. The config menu's
**Plugins** tab has one switch row per built-in or discovered plugin: `Space` or
a click toggles the switch, `Enter` saves the map and reloads the plugin
registry, removing contributions of switched-off plugins and rebuilding prompts
and mode ids that pointed at removed surfaces. Read-only problem rows show
discovery/load diagnostics.

Slash commands:

```text
/plugins [list]             list installed plugins, their source, version and active state
/plugins reload              re-read manifests and plugin states, deactivating removed/disabled
                              plugins and re-importing enabled external entries from disk
/plugins enable <id>        set pluginStates[id] = true, save config, reload plugins
/plugins disable <id>       set pluginStates[id] = false, save config, reload plugins
```

`reloadPlugins` is also called after `/reload`, a disk-watch config reload, and
a web config patch, so hand edits to `pluginStates` or plugin folders take
effect without restarting cucode. External entry modules are torn down and
re-imported through Bun's `require` with their cache entry dropped, so code
changes on disk land on reload. Built-in plugins are modules loaded at startup
and keep their identity across reloads.

## Example external plugin

A workspace plugin folder `<cwd>/.cucode/plugins/echo/plugin.json` with
`entry: "index.js"` and:

```js
export function activate(ctx) {
  ctx.registerCommand({
    name: "echo",
    description: "repeat the text after /echo",
    surfaces: ["code"],
    handler(rest) {
      ctx.log(`echo received ${rest.length} chars`); // plugin diagnostics
      return true;
    },
  });
  ctx.registerTool({
    definition: {
      type: "function",
      function: {
        name: "plugin_echo",
        description: "echo text back",
        parameters: {
          type: "object",
          properties: { text: { type: "string" } },
        },
      },
    },
    surfaces: ["code"],
    execute(args) {
      return `echo:${args.text ?? ""}`;
    },
  });
  ctx.registerPromptSection({
    id: "echo-note",
    surfaces: ["code"],
    text: () => "Plugin note: plugin_echo is installed.",
  });
  ctx.registerHook("turnEnd", () => ctx.log("echo plugin saw a turn settle"));
  ctx.onDispose(() => ctx.log("echo plugin disposed"));
}
```

External plugins execute code in the cucode process; install only plugins you
trust. Built-in plugins are disabled only through `config.json` (`pluginStates`)
or `/plugins disable`; the framework has no runtime dependency on external
packages beyond Bun's module loader.

See [Configuration](configuration.md) for `pluginStates` and config-menu rows,
and [Slash commands](slash-commands.md) for `/plugins`.
