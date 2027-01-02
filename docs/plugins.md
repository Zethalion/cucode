# Plugins

cucode has a built-in plugin framework: commands, tools, hooks, prompt blocks,
status segments, config schemas and menu fields, UI contributions, protocol
entrypoints, provider capabilities, compaction services and whole top-level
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
| `skills` | Skill discovery and state, the compact prompt index, the `skill` tool, `/skill` and `/skill:<name>`, completion, and dynamic Skills config rows. |
| `provider-profiles` | Saved provider connections, model-family profile commands, `/model`, `/models`, `/provider`, `/profile`, the model-picker overlay, and the Connection config-menu rows. |
| `provider-capability` | Context-window, thinking, and batch capability probes; the provider contribution consumed by core telemetry with a disabled-plugin fallback. |
| `debug-log` | `/debug` and `/actions`, debug channel hints, and the Debug config-menu rows. |
| `updates` | GitHub release fetching, update state, startup/menu-open checks, and the About panel's Updates row. |
| `subagents` | Bounded read-only worker conversations, the capability-gated `subagent` tool, worker hooks, and delegation prompt text. |
| `mcp-client` | MCP server connections, `/mcp`, dynamic tool routing, and the MCP config-menu contribution. |
| `memory` | Cross-session memory tools, prompt injection, `/memory`, and the Memory config-menu/manager contribution. |
| `stats-view` | `/stats` and the full-size Stats session view; core `stats.ts` remains the aggregation contract. |
| `undo-picker` | `/undo` and the conversation history picker overlay; core `pickers.ts` and `undo.ts` remain the session contracts. |
| `speed-status` | Speed worker lifecycle, the inline tok/s status segment, and the Show thinking config row. |
| `media-render` | Terminal image previews, kitty/sixel graphics handling, and the Image vision config row. |
| `web-server` | The `web` protocol entrypoint, HTTP/SSE transport, and HTML application shell. |
| `acp-server` | The `acp` protocol entrypoint and JSON-RPC/stdio transport. |

All sixteen start enabled. Switching `persona-chat` off leaves cucode with only the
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
  "defaultEnabled": true,
  "config": [
    { "key": "echoGreeting", "kind": "string", "default": "hello", "env": "ECHO_GREETING" }
  ]
}
```

`id` must match `^[a-z0-9][a-z0-9._-]*$`; `entry` defaults to `index.ts` and
must stay inside the plugin folder. The entry module exports `activate(ctx)`
(and optionally `manifest`; the manifest from the module wins where the two
disagree). A folder without a valid manifest, a missing entry, malformed JSON,
or a duplicate id records a plugin diagnostic instead of silently vanishing.

The optional `config` array declares top-level `config.json` keys. Descriptors
support `string`, `number`, `boolean`, `enum`, and `json` kinds, plus `default`,
`env`, `choices`, `min`, `max`, and `integer`. A module can instead export the
same array as `config`; module descriptors are merged with manifest descriptors.
Unknown keys are preserved while a plugin is disabled, and descriptor defaults,
environment overrides, and validation are applied on activation and config
reload. Menu rows use the descriptor for live values and save validation.

External plugins are loaded asynchronously at startup and redraw when they
land. Errors and `log(...)` calls land in the plugin error list, visible in
`/plugins` and as read-only diagnostics in the config menu's Plugins tab.

## Plugin contributions

`activate(ctx)` receives a `PluginContext`:

| Method | Contribution |
| ------- | -------------- |
| `registerCommand` | Slash command (`name`, `description`, optional `surfaces`, `handler(rest, state, context?)`). The optional context carries live `config`, `cwd`, and `state`. Colon commands receive the colon-prefixed rest. |
| `registerSurface` | A top-level `PluginSurface` (`id`, `label`, `description`, optional startup row, commands/help, tool policy/list, agent modes, chat mode, system prompt, memory store/namespace, reasoning knob, transcript view, title/compaction wording, status override, mode colour, enter/edit/restore/carry hooks, tool-unavailable message). |
| `registerHook` | A hook handler for one of `sessionStart`, `promptSubmit`, `assistantReply`, `turnStart`, `turnEnd`, `toolCall`, `toolResult`, `finish`, `compaction`, `modeSwitch`, `configReload`, `shutdown`. Handlers receive a `PluginHookEvent` carrying the tab `state` when there is one plus payload fields. Decision hooks may return a `PluginHookResult`. |
| `registerTool` | A tool definition and executor, optionally limited to surfaces. `enabled(context)` adds a predicate, `write` opts into plan-mode refusal, and `purpose` supplies menu metadata. The execution context includes config/cwd/state, shell-background and outside-permission callbacks, `askUser`, task slots, provider capability, abort signal, and nested `runTool`. |
| `registerPromptSection` | Extra text appended to the frozen system prompt (`id`, optional `surfaces`, `text(state, config)`). |
| `registerStatusSegment` | Extra plain segment appended to the status row (`id`, `text(state, config)`); empty text is omitted. |
| `registerConfigSchemas` | Plugin-owned config descriptors. Defaults, environment overrides, validation, and persistence use the same registry as manifest/module descriptors. |
| `registerConfigField` | A `MenuField` row inserted into a named config-menu group. Descriptor-backed rows refresh from live config and are validated on save. |
| `registerMenuAction` | A named button action. Space or a click invokes it with the row and `{ state, config, cwd }`; an unknown action falls through to the core editor. |
| `registerCompletionProvider` | A colon-command or other completion provider. Providers return candidate strings; core de-duplicates and sorts them. |
| `registerOverlay` | A plugin-owned overlay with optional `open`, `close`, `handleKey`, and `render` hooks. No active overlay leaves the core router/renderer untouched. |
| `registerSessionView` | A full session view (`id`, `label`, `render`). It appears in the extended view tab strip and disappears when the plugin is disabled. |
| `registerTranscriptRenderer` | An optional transcript renderer. The first non-empty result wins; otherwise the core transcript renderer runs. |
| `registerProtocol` | A CLI protocol entrypoint (`id`, `mode`, `start`, optional `stop`). Startup awaits plugin loading before resolving the mode; shutdown stops transports. |
| `registerProvider` | An optional provider capability contribution. `detectCapabilities` returns a capability, `null` for explicit unknown, or `undefined` to use core probing. |
| `registerCompaction` | The compaction service (`triggerTokens`, `contextTokensGuard`, `compactMessages`, `report`). |
| `onDispose(callback)` | Cleanup run when the plugin is deactivated, switched off, reloaded or shutdown. |
| `log(message)` | Record a plugin diagnostic in the error list. |

Every contribution is tagged with the plugin's id. Deactivation removes every
tagged item — commands, surfaces, hooks, tools, prompt sections, status
segments, config schemas/fields, UI contributions, protocol entrypoints,
provider capabilities and compaction services — then runs disposers.

## Hooks in core

Core fires the documented hooks at the relevant lifecycle points:

- `sessionStart`: restoring a saved session or starting a fresh one in a new tab.
- `promptSubmit`, `assistantReply`: user prompts and completed model replies
  (already used by chat memory).
- `turnStart`: entering a turn before the first provider request. It is awaited,
  so a plugin can add start guidance without racing the request.
- `toolCall`: before a tool executes, including built-in, plugin, nested, and
  MCP calls. The event carries `name`, `tool`, `args`, `rawArguments`, `callId`,
  `state`, `config`, `cwd`, `mode`, and `cucodeMode`. Return `{ args }` to replace
  the arguments or `{ refusal }` to prevent execution.
- `toolResult`: after a tool executes. The event also carries `output`, `error`,
  and `isError`. Return `{ output }` to replace the text returned to the model.
- `finish`: before a turn is saved or settled. The event carries `state`,
  `stopReason`, `steps`, and `finishStatus`. Return `{ refusal, continuation }`
  to hold the finish and queue a continuation prompt. A `continuation` without
  a refusal also requests another model turn during an attempted finish.
- `turnEnd`: after the turn has settled, including a compacted or interrupted
  tail. This remains a notification hook.
- `compaction`: compaction plugin hooks around a compaction pass.
- `modeSwitch`: switching coding/chat surface or plan/build mode through the
  core helpers.
- `configReload`: `/reload`, disk-watch config reload and web config edits.
- `shutdown`: `quit` before process exit and plugin teardown.

`invokePluginHook` dispatches notification handlers synchronously and catches
async failures, recording them instead of crashing the session.
`invokePluginHookAsync` awaits decision handlers in registration order and
collects their `PluginHookResult` values. Handler failures are recorded in the
plugin diagnostics and do not crash the host.

For example, a wrapper can add a default shell timeout and hold an unfinished
build:

```js
ctx.registerHook("toolCall", async (event) => {
  if (event.name === "shell" && !("timeout" in event.args)) {
    return { args: { ...event.args, timeout: 30_000 } };
  }
});
ctx.registerHook("finish", async (event) => {
  if (event.finishStatus === "attempt" && !checksPassed(event.state)) {
    return {
      refusal: "The current revision has not passed its checks.",
      continuation: "Run the checks, fix any failures, and then finish.",
    };
  }
});
```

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

Tab and the slash typeahead complete `list`, `reload`, `enable`, and `disable`,
then complete installed plugin ids for `enable <id>` and `disable <id>`.

`reloadPlugins` is also called after `/reload`, a disk-watch config reload, and
a web config patch, so hand edits to `pluginStates` or plugin folders take
effect without restarting cucode. External entry modules are torn down and
re-imported through Bun's `require` with their cache entry dropped, so code
changes on disk land on reload. Built-in plugins are deactivated and activated
again through the same controlled path, so their commands, tools, config rows,
UI contributions, and other dynamic contributions are rebuilt rather than kept
frozen.

## Activation, UI, and protocol context

`PluginContext` exposes live `config`, `cwd`, and optional `state` during
activation. Command handlers receive the same values in their optional third
argument. External entries are loaded from the plugin folder through Bun's
module loader; built-in entries are source modules. Activation and hook errors
are reported in `/plugins` and the Plugins config tab.

UI contributions are deliberately generic. Core owns the screen and state;
plugins own rows, actions, overlays, views, completion, and rendering hooks.
Every hook has an empty-registry fallback, so disabling a plugin never leaves a
broken popup, view, or transcript path.

Protocol entrypoints use `registerProtocol({ id, mode, start, stop? })`. The
CLI mode is resolved only after plugin loading, before the terminal/TUI frame.
The owning entrypoint starts and stops its HTTP or stdio transport; core does
not need a hard-coded `web`/`acp` startup branch.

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

### Optional Modulator wrapper

This repository includes an optional workspace wrapper at
`.cucode/plugins/modulator/`. It is disabled by default. Set `modulatorPath` (or
`MODULATOR_PATH`) to a [PathGuided Modulator](https://github.com/PathGuided/modulator)
checkout, then run `/plugins enable modulator`. The wrapper translates cucode's
`turnStart`, `toolCall`, `toolResult`, and `finish` hooks into Modulator events
and applies Modulator's decisions through the new decision-hook API. Its
`modulatorRole`, `modulatorMode`, and `modulatorStateDir` settings are optional;
state defaults to a directory outside the checkout.

See [Configuration](configuration.md) for `pluginStates` and config-menu rows,
and [Slash commands](slash-commands.md) for `/plugins`.
