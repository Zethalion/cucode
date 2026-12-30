import { recoverQueuedMessage } from "./dispatch";
import { applySavedSettingsPrompt, applySystemPrompt, memorySavedThisSession, precomputePromptBlocks, state, syncMemoryStore, tabs } from "./sessions";
import { selection } from "./input";
// (phase 7) moved to input.ts:
// The ESC config menu: editable field tables (agents, MCP servers, skills,
// debug channels), the memory manager overlay, the system-prompt editor
// helpers, and the keystroke routing for all three. Carved from main.ts in
// the main-split refactor, verbatim; menu state all lives on AppState,
// so no writes cross the module edge.

import { GITHUB_URL, appVersion, buildInfo } from "./about";
import { estimateContextTokens } from "./api";
import { existsSync } from "node:fs";
import {
  CONFIG_FILE,
  Config,
  ConfigScope,
  DEFAULT_MAX_STEPS,
  DEFAULT_MAX_TOOL_CALLS,
  DiffMode,
  SKILL_STATES,
  SkillState,
  mcpToolEnabled,
  projectConfigFile,
  projectOverrides,
  saveConfig,
  settingsFileFor,
  toolEnabled,
} from "./config";
import { DEBUG_CHANNELS, DebugChannel } from "./debug";
import { DEBUG_CHANNEL_HINTS } from "./helptext";
import { Key } from "./keys";
import { McpConnection, McpServerConfig, McpTool, closeMcpConnection, connectMcpServer, mcpEndpoint, mcpToolDefinitions } from "./mcp";
import { MEMORY_KINDS, MemoryRow, addMemory, deleteMemory, listMemories, setPinned, updateMemory } from "./memory";
import { cols, drawNow, requestRender, rows } from "./render";
import { discoverSkills, skillRoots } from "./skills";
import { startDeferredStartupDetection, startUpdateCheck, updateCheck, updateText } from "./telemetry";
import { normalizeProviderProfiles, selectProviderProfile, type ProviderProfile, type ProviderServerProfile } from "./providerProfiles";
import { setAmbiguousWide, stripControls } from "./text";
import { TOOL_DEFINITIONS, disabledToolNames, enabledToolDefinitions } from "./tools";
import { normalizeCucodeMode, type AgentMode, type CucodeMode } from "./mode";
import { pluginConfigFields, pluginToolDefinitions, surfaceFor } from "./surfaces";
import { pluginMenuFields, reloadPlugins } from "./plugins";
import { MemoryManagerState, MenuField, McpFormState, McpFormValues, PromptEditorState, PromptLine, promptEditorLayout, renderScreen, wrapPromptLines } from "./ui";
import { applyMouseCapture, config, info, quit, start } from "./main";


// Live connections to external MCP tool servers, keyed by config name.
// Global (not per-tab): the server list lives in config.json, and every
// tab's turns draw from the same tool pool.

export const mcpConns = new Map<string, McpConnection>();

/** One OpenAI-style tool entry as sent to the provider. */
export type ToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
};

/**
 * Tool definitions contributed by every connected MCP server, minus the tools
 * switched off per server. The filter lives here so the model is never offered
 * a tool cucode would refuse it for.
 */
export function mcpToolDefs(): ToolDefinition[] {
  return [...mcpConns.values()]
    .flatMap((c) => mcpToolDefinitions(c))
    .filter((t) => mcpToolEnabled(config, t.function.name));
}

/** The full tool list for a request: the built-ins that are switched on, plus
 * whatever the connected MCP servers offer. A tool switched off in the config
 * menu's Tools tab never reaches the model at all. */
export function allToolDefinitions(
  mode: AgentMode = "build",
  cucodeMode: CucodeMode = "code",
): ToolDefinition[] {
  const surface = surfaceFor(cucodeMode);
  if (surface?.toolPolicy === "none") return [];
  const base = surface?.tools ? surface.tools(config) : enabledToolDefinitions(config, mode);
  return [...base, ...pluginToolDefinitions(cucodeMode), ...mcpToolDefs()];
}

/**
 * What each built-in tool is for, in one line, for the Tools tab. The registry
 * descriptions run 300+ characters and the hint strip fits about 380, so a
 * copied description would push the switch explanation out of view; a tool
 * missing from this map falls back to its own description instead.
 */
const TOOL_PURPOSES: Record<string, string> = {
  read_file: "Read a text file with numbered lines; an image comes back as a measured summary plus a clickable thumbnail.",
  write_file: "Replace a whole file with new text, creating parent folders as needed.",
  edit_file: "Swap one exact snippet inside a file for another - the surgical edit.",
  glob: "Find files by pattern (e.g. **/*.ts) instead of walking the tree.",
  grep: "Search file contents with a regular expression.",
  shell: "Run a command in Git Bash or pwsh; slow ones move to the background and report back later.",
  remember: "Save a durable fact or preference to cross-session memory.",
  recall: "Search that memory store for records from earlier sessions.",
  skill: "Load one installed skill's full instructions by exact name.",
};

/**
 * Tools-tab rows: one switch per built-in tool in registry order (the label
 * carries the tool name; saveMenu reads it back from there, like the skill
 * rows do). Switching a tool off removes it from the request's tool array, so
 * the model stops seeing it; runTool also refuses it if a model calls the name
 * anyway, and the system prompt lists what is gone.
 */
export function toolMenuFields(): MenuField[] {
  return TOOL_DEFINITIONS.map((tool): MenuField => ({
    key: "toolState",
    label: tool.function.name,
    value: toolEnabled(config, tool.function.name) ? "on" : "off",
    cycle: ["on", "off"],
    hint:
      `${TOOL_PURPOSES[tool.function.name] ?? tool.function.description} ` +
      "Space or a click switches it off for every tab: the model is no longer offered the tool, and a call that arrives anyway is refused. External MCP tools have their own switches on the MCP tab; the Files tab picks which settings file this lands in.",
  }));
}

/**
 * Files-tab rows: where settings are written, and the two files that are read.
 * Both layers always load (the project file wins for the keys it holds); the
 * switch only picks the destination of a save.
 */
export function settingsMenuFields(cwd: string = process.cwd()): MenuField[] {
  const projectFile = projectConfigFile(cwd);
  const sameFile = projectFile === CONFIG_FILE;
  const projectExists = !sameFile && existsSync(projectFile);
  return [
    {
      key: "settingsScope",
      label: "Save location",
      value: config.settingsScope,
      cycle: ["global", "local"],
      hint: "global: config changes land in the machine-wide file every folder shares. local: they land in this folder's .cucode/config.json, so the project carries its own setup (commit it to share with your team - it holds the API key too, so many gitignore it). Either way both files are always read, the project one winning for the keys it holds.",
    },
    {
      key: "settingsFile",
      label: "Saves to",
      value: settingsFileFor(config, cwd),
      readonly: true,
      hint: `The file the config menu and the slash commands write right now: the ${config.settingsScope === "local" ? "project file" : "machine-wide file"}.`,
    },
    {
      key: "settingsFile",
      label: "Global file",
      value: CONFIG_FILE,
      readonly: true,
      hint: existsSync(CONFIG_FILE)
        ? "The machine-wide settings file, read as the base layer in every folder."
        : "The machine-wide settings file - not created yet. cucode runs on defaults until you save here.",
    },
    {
      key: "settingsFile",
      label: "Project file",
      value: sameFile
        ? "same as global (this folder is the settings home)"
        : projectExists
          ? projectFile
          : `none - switch Save location to local, or create ${projectFile}`,
      readonly: true,
      hint: `This folder's own settings layer, read on top of the global file: whatever keys it holds win here and nowhere else. Currently ${
        sameFile
          ? "the same file as the global one"
          : projectExists
            ? `present - delete ${projectFile} to drop the project's overrides`
            : "absent, so the global settings decide everything"
      }. Tool switches and the model choice are what people usually pin per project.`,
    },
  ];
}

/** One-line status for /mcp and the menu hint. */
export function mcpStatusLine(entry: McpServerConfig): string {
  const conn = mcpConns.get(entry.name);
  const status = conn ? conn.status : entry.enabled ? "idle" : "off";
  const err = conn?.status === "failed" && conn.error ? ` — ${conn.error}` : "";
  const offCount = conn ? conn.tools.filter((t) => !mcpToolEnabled(config, t.name)).length : 0;
  const tools = conn ? `, ${conn.tools.length} tool(s)${offCount ? `, ${offCount} switched off` : ""}` : "";
  return `${entry.name}  ${entry.enabled ? "on" : "off"}  ${entry.transport}  ${mcpEndpoint(entry)}  ${status}${err}${tools}`;
}

/** The tools a connected server contributed, in the order it listed them. */
export function mcpServerTools(name: string): McpTool[] {
  return mcpConns.get(name)?.tools ?? [];
}

/**
 * Rows for the config menu's MCP tab. Four views share the tab: the server
 * list, a server's management submenu (opened by clicking its name or
 * pressing Enter on it), that server's tools - from there or via `t` - each
 * with its own switch, and the add/edit form (opened by "add a server…" or
 * "edit settings"), which collects the settings in transport-aware input
 * rows instead of raw JSON. A server that offers twelve tools rarely has
 * twelve you want, and closing the whole connection to silence one is the
 * wrong trade.
 */
export function mcpMenuFields(): MenuField[] {
  const viewed = state.mcpToolsFor;
  const managed = state.mcpManageFor;
  if (state.mcpForm) return state.mcpForm.rows;
  if (managed && !viewed) {
    const entry = config.mcpServers.find((e) => e.name === managed);
    if (!entry) {
      state.mcpManageFor = null;
    } else {
      const conn = mcpConns.get(entry.name);
      const status = conn ? conn.status : entry.enabled ? "idle" : "off";
      const err = conn?.status === "failed" && conn.error ? `: ${conn.error}` : "";
      const toolCount = conn?.tools.length ?? 0;
      const offCount = conn ? conn.tools.filter((t) => !mcpToolEnabled(config, t.name)).length : 0;
      const rows: MenuField[] = [
        {
          key: "mcpState",
          label: "Connection",
          value: entry.enabled ? "on" : "off",
          cycle: ["on", "off"],
          readonly: true,
          payload: entry.name,
          hint:
            `${entry.name} · ${entry.transport} · ${mcpEndpoint(entry)} · ${status}${err} · ` +
            `${toolCount} tool(s)${offCount ? `, ${offCount} switched off` : ""}. Click the pill (or press Space) to switch the whole server on/off; the change is written to the settings file at once.`,
        },
        {
          key: "mcpState",
          label: "edit settings",
          value: "open",
          readonly: true,
          action: "mcpEditOne",
          payload: entry.name,
          hint: "Fill in the server's own fields - name, transport, command + args or url + headers - instead of editing JSON.",
        },
        {
          key: "mcpState",
          label: "reconnect",
          value: "run",
          readonly: true,
          action: "mcpReconnectOne",
          payload: entry.name,
          hint: `Redial ${entry.name} without leaving the menu — the list of its tools refreshes when the handshake answers.`,
        },
        {
          key: "mcpState",
          label: "tools",
          value: "open",
          readonly: true,
          action: "mcpToolsOne",
          payload: entry.name,
          hint: "One switch per tool this server offers, so a twelve-tool server does not have to be silenced whole.",
        },
        {
          key: "mcpState",
          label: "delete server",
          value: "remove",
          readonly: true,
          action: "mcpDeleteOne",
          payload: entry.name,
          hint: `Drop ${entry.name} from the settings file now: its connection closes and its per-tool switches are cleared.`,
        },
        {
          key: "mcpState",
          label: "← servers",
          value: "",
          readonly: true,
          action: "mcpManageBack",
          payload: entry.name,
          hint: "Space or click returns to the server list. Esc closes the menu.",
        },
      ];
      return rows;
    }
  }
  if (viewed) {
    const tools = mcpServerTools(viewed);
    const rows: MenuField[] = tools.map((t) => ({
      key: "mcpTool" as const,
      label: t.tool,
      payload: t.name,
      value: mcpToolEnabled(config, t.name) ? "on" : "off",
      cycle: ["on", "off"],
      hint:
        `${t.name}: ${(t.description || "no description").split("\n")[0].slice(0, 160)} — ` +
        "Space switches this tool only; the server stays connected and its other tools stay offered. Enter saves.",
    }));
    if (!tools.length) {
      rows.push({
        key: "mcpTool",
        label: viewed,
        value: "not connected",
        readonly: true,
        hint: `MCP "${viewed}" is not connected, so its tools are unknown. r reconnects it; the list appears once the handshake answers.`,
      });
    }
    rows.push({
      key: "mcpTool",
      label: "← servers",
      value: "",
      readonly: true,
      action: "mcpBack",
      hint: "Space or click returns to the server list. Enter saves the switches you set; Esc closes the menu and discards them.",
    });
    return rows;
  }

  const fields: MenuField[] = config.mcpServers.map((entry) => {
    const conn = mcpConns.get(entry.name);
    const status = conn ? conn.status : entry.enabled ? "idle" : "off";
    const err = conn?.status === "failed" && conn.error ? `: ${conn.error}` : "";
    const toolCount = conn?.tools.length ?? 0;
    const offCount = conn ? conn.tools.filter((t) => !mcpToolEnabled(config, t.name)).length : 0;
    return {
      key: "mcpState" as const,
      label: entry.name,
      value: entry.enabled ? "on" : "off",
      cycle: ["on", "off"],
      payload: entry.name,
      hint:
        `${entry.transport} · ${mcpEndpoint(entry)} · ${status}${err} · ${toolCount} tool(s)` +
        (offCount ? `, ${offCount} switched off` : "") +
        ". Click the name (or press Enter) to open its manage submenu; click the pill or press Space to switch the connection on/off at once.",
    };
  });
  if (!fields.length) {
    fields.push({
      key: "mcpState",
      label: "Servers",
      value: "none yet",
      readonly: true,
      hint: 'Click "add a server…" (or Space on it) opens the form: name, transport (stdio or http), then command + args or url + headers; a connected server contributes its tools automatically, each with its own switch.',
    });
  }
  fields.push({
    key: "mcpState",
    label: "add a server…",
    value: "",
    readonly: true,
    action: "mcpAdd",
    hint: 'Space or click opens the add form: name, transport (stdio or http), then command + args or url + headers, then save. No JSON required.',
  });
  return fields;
}

/**
 * Rebuild the MCP tab's rows in place, after anything that changes the list
 * (add, delete, switching to the tools view). The menu holds a snapshot of
 * fields, so a structural change has to redraw it or the rows go stale under
 * the cursor.
 */
function refreshMcpRows(): void {
  const menu = state.menu;
  if (!menu) return;
  const group = menu.groups.find((g) => g.name === "MCP");
  if (!group) return;
  group.fields = mcpMenuFields();
  menu.index = Math.min(menu.index, Math.max(0, group.fields.length - 1));
  drawNow();
}

/** The blank entry the add window starts from: a stdio server, the common case. */
export const MCP_ADD_TEMPLATE = JSON.stringify(
  {
    name: "files",
    transport: "stdio",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "/your/folder"],
    enabled: true,
  },
  null,
  2,
);

/**
 * One editor buffer to a server entry, with the complaint spelled out when it
 * is not one. The rules match loadConfig's, so what the window accepts the
 * settings file accepts - and a saved file an older cucode can still read.
 */
export function parseMcpEntry(
  text: string,
  replacing?: string,
): { entry?: McpServerConfig; error?: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { error: `not valid JSON: ${(error as Error).message}` };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "expected one JSON object, like {\"name\": \"files\", ...}" };
  }
  const s = parsed as Record<string, unknown>;
  const name = typeof s.name === "string" ? s.name.trim() : "";
  if (!name) return { error: '"name" is required' };
  if (s.transport !== "stdio" && s.transport !== "http") {
    return { error: '"transport" must be "stdio" or "http"' };
  }
  const entry: McpServerConfig = { name, transport: s.transport, enabled: s.enabled !== false };
  if (typeof s.command === "string" && s.command.trim()) entry.command = s.command.trim();
  if (Array.isArray(s.args)) entry.args = s.args.map((a) => String(a));
  if (typeof s.url === "string" && s.url.trim()) entry.url = s.url.trim();
  if (s.headers && typeof s.headers === "object" && !Array.isArray(s.headers)) {
    entry.headers = Object.fromEntries(
      Object.entries(s.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
    );
  }
  if (entry.transport === "stdio" && !entry.command) return { error: 'a stdio server needs "command"' };
  if (entry.transport === "http" && !entry.url) return { error: 'an http server needs "url"' };
  if (config.mcpServers.some((e) => e.name === name && e.name !== replacing)) {
    return { error: `a server named "${name}" already exists` };
  }
  return { entry };
}

/**
 * The MCP add/edit form. It replaces the raw-JSON window: one input row per
 * setting, and the rows that exist depend on the transport picked - command +
 * args for stdio, url + headers for http(s). The full draft lives in
 * `values` (including the fields the other transport would show); the rows
 * are its visible slice, and typing edits them in place. Nothing is
 * validated or written until "save server" runs.
 */
function mcpFormValuesFrom(entry: McpServerConfig | null): McpFormValues {
  return {
    name: entry?.name ?? "",
    transport: entry?.transport ?? "stdio",
    command: entry?.command ?? "",
    args: entry?.args?.join(" ") ?? "",
    url: entry?.url ?? "",
    headers: entry?.headers
      ? Object.entries(entry.headers)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ")
      : "",
    enabled: (entry?.enabled ?? true) ? "on" : "off",
  };
}

/**
 * Merge the visible rows back into the full draft, so the hidden transport's
 * fields survive a round trip: typing has already landed in the rows, and
 * the switches (transport, enabled) live there too while they are shown.
 */
function mcpMergeRows(form: McpFormState): McpFormValues {
  const v = { ...form.values };
  for (const r of form.rows) {
    if (r.key !== "mcpForm" || r.readonly) continue;
    if (r.label === "name") v.name = r.value;
    else if (r.label === "command") v.command = r.value;
    else if (r.label === "args") v.args = r.value;
    else if (r.label === "url") v.url = r.value;
    else if (r.label === "headers") v.headers = r.value;
    else if (r.label === "transport") v.transport = r.value;
    else if (r.label === "enabled") v.enabled = r.value;
  }
  return v;
}

function mcpFormRows(v: McpFormValues, editing: string | null): MenuField[] {
  const rows: MenuField[] = [
    {
      key: "mcpForm",
      label: "name",
      value: v.name,
      hint:
        "Server id, one word, unique among servers. Its tools reach the model as mcp_<name>_<tool>, so keep it short. " +
        "Type to edit this row; Tab moves between rows.",
    },
    {
      key: "mcpForm",
      label: "transport",
      value: v.transport,
      cycle: ["stdio", "http"],
      hint:
        "stdio: cucode starts a local command and talks MCP over its stdin/stdout (the usual case, e.g. an npx server). " +
        "http: an MCP endpoint reached over http:// or https://. Space or a click on the pill switches; the rows below follow this choice.",
    },
  ];
  if (v.transport === "stdio") {
    rows.push(
      {
        key: "mcpForm",
        label: "command",
        value: v.command,
        hint: "The program to start, e.g. npx, node, docker, or a full path to an executable.",
      },
      {
        key: "mcpForm",
        label: "args",
        value: v.args,
        hint:
          'Arguments separated by spaces; wrap anything containing spaces in quotes. Example: -y @modelcontextprotocol/server-filesystem "C:\\My Files".',
      },
    );
  } else {
    rows.push(
      {
        key: "mcpForm",
        label: "url",
        value: v.url,
        hint: "The MCP endpoint, http:// or https://, e.g. http://127.0.0.1:8787/mcp or https://mcp.example.com/v1.",
      },
      {
        key: "mcpForm",
        label: "headers",
        value: v.headers,
        hint:
          "Optional request headers as Key=Value pairs separated by commas, e.g. Authorization=Bearer xyz, X-Key=abc. " +
          "Leave empty for endpoints that need no auth. A header value may itself contain a colon.",
      },
    );
  }
  rows.push(
    {
      key: "mcpForm",
      label: "enabled",
      value: v.enabled,
      cycle: ["on", "off"],
      hint: "on connects as soon as the form is saved; off stores the server switched off, connectable later from the list.",
    },
    {
      key: "mcpForm",
      label: "save server",
      value: editing ? "update" : "add",
      readonly: true,
      action: "mcpFormSave",
      hint: editing
        ? "Space or click validates the rows and rewrites this server in the settings file at once; its per-tool switches survive a rename. Esc closes the menu and discards the form."
        : "Space or click validates the rows and adds the server to the settings file at once. Esc closes the menu and discards the form.",
    },
    {
      key: "mcpForm",
      label: editing ? "← manage" : "← servers",
      value: "",
      readonly: true,
      action: "mcpFormBack",
      hint: "Space or click discards this form and returns. Enter also saves the form instead.",
    },
  );
  return rows;
}

/** Split an args string on spaces, honouring single and double quotes. */
function splitMcpArgs(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

/**
 * Open the form: no argument for a new server, the name to edit an existing
 * one. The form takes over the MCP tab; the list, manage and tools views are
 * left behind (back rows return to them).
 */
export function openMcpForm(name: string | null): void {
  const entry = name ? config.mcpServers.find((e) => e.name === name) ?? null : null;
  if (name && !entry) return;
  const values = mcpFormValuesFrom(entry);
  state.mcpForm = { editing: name, values, rows: mcpFormRows(values, name) };
  state.mcpToolsFor = null;
  state.mcpManageFor = null;
  refreshMcpRows();
}

/** Discard the form; editing a server returns to its manage submenu. */
export function closeMcpForm(): void {
  const editing = state.mcpForm?.editing ?? null;
  state.mcpForm = null;
  if (editing && config.mcpServers.some((e) => e.name === editing)) state.mcpManageFor = editing;
  refreshMcpRows();
}

/** Rebuild the rows after the transport switch, carrying every typed value. */
export function syncMcpForm(): void {
  const form = state.mcpForm;
  if (!form) return;
  form.values = mcpMergeRows(form);
  form.rows = mcpFormRows(form.values, form.editing);
  const menu = state.menu;
  if (menu) menu.index = Math.min(menu.index, Math.max(0, form.rows.length - 1));
  refreshMcpRows();
}

/**
 * Validate the form rows and apply them: the rules are parseMcpEntry's, fed
 * from the rows instead of typed JSON, so the form and the settings file can
 * never disagree. A valid save writes the file and reconnects at once; an
 * invalid one returns the complaint for the notice strip and changes nothing.
 */
export function saveMcpForm(): string {
  const form = state.mcpForm;
  if (!form) return "No MCP form is open.";
  const v = mcpMergeRows(form);
  const obj: Record<string, unknown> = { name: v.name.trim(), transport: v.transport };
  if (v.transport === "stdio") {
    obj.command = v.command.trim();
    const args = splitMcpArgs(v.args);
    if (args.length) obj.args = args;
  } else {
    obj.url = v.url.trim();
    const h = v.headers.trim();
    if (h) {
      const headers: Record<string, string> = {};
      for (const part of h.split(/[;,]/)) {
        const at = part.indexOf("=");
        if (at < 1 || !part.slice(at + 1).trim()) {
          return `Headers must be Key=Value pairs separated by commas; "${part.trim()}" is not one.`;
        }
        headers[part.slice(0, at).trim()] = part.slice(at + 1).trim();
      }
      obj.headers = headers;
    }
  }
  obj.enabled = v.enabled.trim().toLowerCase() !== "off";
  const { entry, error } = parseMcpEntry(JSON.stringify(obj), form.editing ?? undefined);
  if (!entry) return error ?? "The form is not valid yet.";

  const oldName = form.editing;
  if (oldName) {
    const at = config.mcpServers.findIndex((e) => e.name === oldName);
    if (at === -1) return `MCP server "${oldName}" disappeared; the form was not saved.`;
    if (oldName !== entry.name) {
      // A rename must not orphan the per-tool switches: rekey the prefix.
      const from = `mcp_${oldName}_`;
      const to = `mcp_${entry.name}_`;
      for (const key of Object.keys(config.mcpToolStates)) {
        if (!key.startsWith(from)) continue;
        config.mcpToolStates[to + key.slice(from.length)] = config.mcpToolStates[key];
        delete config.mcpToolStates[key];
      }
    }
    config.mcpServers[at] = entry;
    closeMcpOne(oldName);
  } else {
    config.mcpServers.push(entry);
  }
  saveConfig(config);
  if (entry.enabled) connectMcpOne(entry);
  else closeMcpOne(entry.name);
  state.mcpForm = null;
  if (entry.enabled) state.mcpManageFor = entry.name;
  refreshMcpRows();
  return `MCP "${entry.name}" ${oldName ? "updated" : "added"} (${entry.transport}${entry.enabled ? "" : ", switched off"}) — saved to ${settingsFileFor(config)}.`;
}

/** Delete a server: its config entry, its live connection and its tool switches. */
export function deleteMcpServer(name: string): string {
  const at = config.mcpServers.findIndex((e) => e.name === name);
  if (at === -1) return `No MCP server named "${name}".`;
  config.mcpServers.splice(at, 1);
  for (const key of Object.keys(config.mcpToolStates)) {
    if (key.startsWith(`mcp_${name}_`)) delete config.mcpToolStates[key];
  }
  saveConfig(config);
  closeMcpOne(name);
  if (state.mcpToolsFor === name) state.mcpToolsFor = null;
  if (state.mcpManageFor === name) state.mcpManageFor = null;
  if (state.mcpForm?.editing === name) state.mcpForm = null;
  refreshMcpRows();
  return `MCP "${name}" removed: connection closed, its tool switches cleared. Enter saves nothing further - the file is written.`;
}

/** Retry a failed or changed connection without leaving the menu. */
export function reconnectMcpServer(name: string): string {
  const entry = config.mcpServers.find((e) => e.name === name);
  if (!entry) return `No MCP server named "${name}".`;
  if (!entry.enabled) return `MCP "${name}" is switched off; Space turns it on first.`;
  connectMcpOne(entry);
  return `MCP "${name}" reconnecting: ${mcpEndpoint(entry)}.`;
}

/** Show one server's tool switches; Space returns to the server list. */
export function openMcpTools(name: string): void {
  if (!config.mcpServers.some((e) => e.name === name)) return;
  state.mcpToolsFor = name;
  state.mcpForm = null;
  refreshMcpRows();
}

/**
 * Open one server's management submenu (connection switch, edit, reconnect,
 * tools, delete). This is what clicking the server's name in the list does;
 * the switch pill on the list row toggles without entering the submenu.
 */
export function openMcpManage(name: string): void {
  if (!config.mcpServers.some((e) => e.name === name)) return;
  state.mcpManageFor = name;
  state.mcpToolsFor = null;
  state.mcpForm = null;
  refreshMcpRows();
}

export function closeMcpManage(): void {
  state.mcpManageFor = null;
  refreshMcpRows();
}

/**
 * Switch a server on or off and make it stick right away: the settings file
 * is rewritten and the connection opened or dropped, exactly like /mcp on|off.
 * A server toggle is an action, not a pending edit, so neither Enter nor Esc
 * can silently undo it.
 */
export function setMcpEnabled(name: string, want: boolean): string {
  const entry = config.mcpServers.find((e) => e.name === name);
  if (!entry) return `No MCP server named "${name}".`;
  entry.enabled = want;
  saveConfig(config);
  if (want) connectMcpOne(entry);
  else closeMcpOne(name);
  refreshMcpRows();
  return `MCP "${name}" ${want ? "enabled" : "disabled"} — saved to ${settingsFileFor(config)}.`;
}

export function closeMcpTools(): void {
  state.mcpToolsFor = null;
  refreshMcpRows();
}

/**
 * Keys the MCP tab answers beyond the usual menu ones. Returns false when the
 * key belongs to the generic handler, so navigation and typing keep working.
 */
export function handleMcpMenuKey(key: Key, selected: MenuField): boolean {
  if (key.kind === "paste" && state.mcpForm) {
    if (!selected.readonly && !selected.cycle && !selected.action) {
      selected.value += menuPasteText(key.text);
      const menu = state.menu;
      if (menu) menu.notice = "";
      return true;
    }
  }
  if (key.kind !== "char") return false;
  const ch = key.ch.toLowerCase();
  // The add/edit form: Space runs the save and back rows, and switches the
  // transport (which reshapes the rows). Everything else - letters, digits,
  // Space inside a text row - belongs to the generic handler, which types
  // into the selected row or cycles the enabled pill.
  if (state.mcpForm) {
    if (ch === " " && selected.action === "mcpFormSave") {
      const menu = state.menu;
      if (menu) menu.notice = saveMcpForm();
      return true;
    }
    if (ch === " " && selected.action === "mcpFormBack") {
      closeMcpForm();
      return true;
    }
    if (ch === " " && selected.key === "mcpForm" && selected.label === "transport" && selected.cycle) {
      cycleMenuField(selected);
      syncMcpForm();
      return true;
    }
    return false;
  }
  if (ch === " " && selected.action === "mcpAdd") {
    openMcpForm(null);
    return true;
  }
  if (ch === " " && (selected.action === "mcpBack" || selected.action === "mcpManageBack")) {
    closeMcpTools();
    closeMcpManage();
    return true;
  }
  // The management submenu's rows are buttons: Space runs the one under the
  // cursor instead of cycling or typing.
  if (ch === " " && selected.action === "mcpEditOne") {
    openMcpForm(selected.payload ?? state.mcpManageFor ?? "");
    return true;
  }
  if (ch === " " && selected.action === "mcpReconnectOne") {
    const menu = state.menu;
    if (menu) menu.notice = reconnectMcpServer(selected.payload ?? state.mcpManageFor ?? "");
    return true;
  }
  if (ch === " " && selected.action === "mcpToolsOne") {
    openMcpTools(selected.payload ?? state.mcpManageFor ?? "");
    return true;
  }
  if (ch === " " && selected.action === "mcpDeleteOne") {
    const menu = state.menu;
    if (menu) menu.notice = deleteMcpServer(selected.payload ?? state.mcpManageFor ?? "");
    return true;
  }
  // Space on the Connection row of the management submenu: the switch flips
  // and sticks (the file is written), unlike the pending edits elsewhere.
  if (
    ch === " " &&
    state.mcpManageFor &&
    !state.mcpToolsFor &&
    selected.label === "Connection"
  ) {
    const menu = state.menu;
    const want = selected.value.trim().toLowerCase() !== "on";
    if (menu) menu.notice = setMcpEnabled(state.mcpManageFor, want);
    return true;
  }
  // Space on a server row in the list toggles the connection the same way.
  if (ch === " " && !state.mcpToolsFor && !state.mcpManageFor && selected.key === "mcpState" && !selected.readonly) {
    const menu = state.menu;
    const want = selected.value.trim().toLowerCase() !== "on";
    if (menu) menu.notice = setMcpEnabled(selected.payload ?? "", want);
    return true;
  }
  // Enter on a server row opens its management submenu; that is intercepted
  // in handleMenuKey before saveMenu, because Enter is not a char key.
  const server =
    state.mcpToolsFor ??
    ((selected.key === "mcpState" || selected.action?.startsWith("mcp")) && selected.payload
      ? selected.payload
      : state.mcpManageFor ?? "");
  if (ch === "a" && !state.mcpToolsFor && !state.mcpManageFor) {
    openMcpForm(null);
    return true;
  }
  if (!server || selected.readonly) return false;
  if (ch === "e") {
    openMcpForm(server);
    return true;
  }
  if (ch === "d") {
    const menu = state.menu;
    if (menu) menu.notice = deleteMcpServer(server);
    return true;
  }
  if (ch === "r") {
    const menu = state.menu;
    if (menu) menu.notice = reconnectMcpServer(server);
    return true;
  }
  if (ch === "t" && !state.mcpToolsFor && !state.mcpManageFor) {
    openMcpTools(server);
    return true;
  }
  return false;
}

/** Drop a connection (kill a stdio server, fail pending calls). */
export function closeMcpOne(name: string): void {
  const conn = mcpConns.get(name);
  if (!conn) return;
  mcpConns.delete(name);
  closeMcpConnection(conn);
}

/**
 * Connect one enabled server in the background: a placeholder lands in the
 * map immediately (status connecting) so the menu and /mcp show it, and the
 * handshake result redraws when it lands.
 */
export function connectMcpOne(entry: McpServerConfig): void {
  closeMcpOne(entry.name);
  mcpConns.set(entry.name, {
    config: entry,
    status: "connecting",
    error: "",
    tools: [],
    nextId: 0,
    pending: new Map(),
  });
  void connectMcpServer(entry).then((conn) => {
    // The entry may have been removed or re-added while connecting.
    if (mcpConns.get(entry.name)?.config !== entry) {
      closeMcpConnection(conn);
      return;
    }
    mcpConns.set(entry.name, conn);
    if (conn.status === "connected") {
      info(`MCP "${entry.name}" connected: ${conn.tools.length} tool(s).`);
    } else {
      info(`MCP "${entry.name}" failed: ${conn.error}`);
    }
    drawNow();
  });
}

/** Connect every enabled server at startup (fire-and-forget). */
export function connectMcpAll(): void {
  for (const entry of config.mcpServers) {
    if (entry.enabled) connectMcpOne(entry);
  }
}


/**
 * Rows for the config menu's Skills tab: the master switch, the two scan
 * folders, and one state-cycling row per discovered skill (the label carries
 * the skill name; saveMenu reads it back from there). Discovery reads only
 * each file's frontmatter head — skill bodies stay on disk until the skill
 * tool loads one.
 */
export function skillMenuFields(): MenuField[] {
  const roots = skillRoots(process.cwd());
  const fields: MenuField[] = [
    {
      key: "skillsEnabled",
      label: "Skills index",
      value: config.skillsEnabled ? "on" : "off",
      cycle: ["on", "off"],
      hint: "on: a compact index of installed skills (name + one-line description only) rides in the system prompt, so the model can pull a skill's full body on demand with the skill tool. Skill bodies are never read at session start.",
    },
    {
      key: "skillsDir",
      label: "Skills home",
      value: roots.global,
      readonly: true,
      hint: "Global skills: drop a folder holding a SKILL.md here (frontmatter with name: and description:, body = the instructions) to offer it in every workspace.",
    },
    {
      key: "skillsDir",
      label: "Skills ws",
      value: roots.workspace,
      readonly: true,
      hint: "Workspace skills: same layout, this project only; a workspace skill overrides a global skill with the same name.",
    },
  ];
  const skills = discoverSkills(config, process.cwd(), roots);
  if (!skills.length) {
    fields.push({
      key: "skillsDir",
      label: "Skills found",
      value: "0",
      readonly: true,
      hint: "No skills installed: create <name>/SKILL.md under either folder above (or a flat <name>.md), then reopen this menu.",
    });
  }
  for (const skill of skills) {
    fields.push({
      key: "skillState",
      label: skill.name,
      value: skill.state,
      cycle: [...SKILL_STATES],
      hint: `${skill.description} (${skill.source} skill). Space or a click cycles the state: enabled — listed as available, the model loads it with the skill tool when a task matches; dormant — idle, loaded only when the user asks for it by name; disabled — listed for awareness, the skill tool refuses it.`,
    });
  }
  return fields;
}
/** A plugin's static menu row keeps the value it captured at activation; read
 *  the live config value when the menu opens, so a reload or env override is
 *  what the row shows (and what Enter saves back). */
function refreshPluginConfigField(field: MenuField): MenuField {
  const value = (key: MenuField["key"]): string | undefined => {
    switch (key) {
      case "compactTriggerPercent":
        return String(config.compactTriggerPercent);
      case "compactKeepTokens":
        return String(config.compactKeepTokens);
      case "compactInstructions":
        return config.compactInstructions;
      case "compactShowSummary":
        return config.compactShowSummary ? "on" : "off";
      case "chatMemoryPolicy":
        return config.chatMemoryPolicy;
      case "chatShowReasoning":
        return config.chatShowReasoning ? "show" : "hide";
      default:
        return undefined;
    }
  };
  const live = value(field.key);
  return live === undefined ? field : { ...field, value: live };
}

export function openMenu(): void {
  if (updateCheck.status === "failed") startUpdateCheck();
  // The MCP tab always starts on the server list, wherever it was left.
  state.mcpToolsFor = null;
  state.mcpManageFor = null;
  state.mcpForm = null;
  const activeProviderProfile = config.providerProfiles.find((profile) => profile.id === config.activeProviderProfile);
  const activeProviderServer = activeProviderProfile?.servers.find((server) => server.id === config.activeProviderServer)
    ?? activeProviderProfile?.servers[0];
  state.menu = {
    open: true,
    groups: [
      {
        name: "About",
        fields: [
          {
            key: "about",
            label: "Version",
            value: appVersion(),
            readonly: true,
            hint: "The installed cucode version, read from package.json.",
          },
          {
            key: "about",
            label: "Build",
            value: buildInfo(),
            readonly: true,
            hint: "Git commit (and date) the running source was checked out at, so bug reports can name the exact build.",
          },
          {
            key: "about",
            label: "GitHub",
            value: GITHUB_URL,
            readonly: true,
            hint: "Project page: source, issues and releases live there.",
          },
          {
            key: "about",
            label: "Updates",
            value: updateText(),
            readonly: true,
            hint: "Latest release on GitHub, checked once at startup. 'no releases published yet' is a fact about the repo, not a connection problem.",
          },
        ],
      },
      {
        name: "Connection",
        fields: [
          {
            key: "providerProfile",
            label: "Provider profile",
            value: config.activeProviderProfile || "manual",
            cycle: ["manual", ...config.providerProfiles.map((profile) => profile.id)],
            hint: "Saved provider profiles keep multiple servers and models together. Local, Custom and Other are starting points; /provider adds or edits them. Choose manual to edit the connection directly.",
          },
          {
            key: "providerServer",
            label: "Server",
            value: activeProviderProfile ? activeProviderServer?.id ?? "manual" : "manual",
            cycle: activeProviderProfile && activeProviderProfile.servers.length
              ? activeProviderProfile.servers.map((server) => server.id)
              : ["manual"],
            hint: "Server within the selected provider profile. Each server can save its own URL, API key and list of models.",
          },
          {
            key: "providerUrl",
            label: "Provider URL",
            value: config.providerUrl,
            hint: "Base URL of the OpenAI-compatible server, usually ending in /v1. Works with local llama.cpp, Ollama or LM Studio as well as hosted APIs. Changing it re-probes the provider for its context size.",
          },
          {
            key: "apiKey",
            label: "API key",
            value: config.apiKey,
            hint: "Bearer token sent with every request. Leave empty for local servers that need no key; required by most hosted providers.",
          },
          {
            key: "model",
            label: "Model",
            value: config.model,
            cycle: activeProviderProfile && activeProviderServer && activeProviderServer.models.length > 0
              ? activeProviderServer.models
              : undefined,
            hint: "Model id requested from the provider. With a provider profile active, this row selects any model saved on the chosen server; choose manual in Provider profile to type an arbitrary id. /models lists what the provider exposes.",
          },
        ],
      },
      {
        name: "Files",
        fields: settingsMenuFields(),
      },
      {
        name: "Context",
        fields: [
          {
            key: "maxContext",
            label: "Max context",
            value: String(config.maxContext),
            numeric: { min: 1024, max: 10_000_000, step: 1024 },
            hint: "Token budget of the model's context window. Normally detected from the provider automatically at startup and whenever the URL changes; set it by hand only when detection finds nothing.",
          },
          {
            key: "systemPrompt",
            label: "System prompt",
            value: config.systemPrompt,
            hint: "The instructions every session starts with (/system). Space or a click opens an edit window with the whole text selected, ready to copy/paste; Enter there applies it back to this row, Enter in the menu saves. Memory is appended on top.",
          },
          {
            key: "projectDocsEnabled",
            label: "Project docs",
            value: config.projectDocsEnabled ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on (the default): AGENTS.md and HANDOVER.md in the workspace root are ingested automatically. AGENTS.md rides as binding project rules; HANDOVER.md as the living work file the model keeps updated through multi-session tasks. A fresh session gets both in the system prompt before its first prompt; in a running conversation a file change appends at the end instead, never disturbing the provider's cached prefix. Env override: CUCODE_PROJECT_DOCS=off.",
          },
          {
            key: "reasoningInContext",
            label: "Reasoning ctx",
            value: config.reasoningInContext ? "include" : "exclude",
            cycle: ["include", "exclude"],
            hint: "include (the default): replay each reply's reasoning channel, so later turns see the model's own thinking and the engine reuses the KV checkpoint it parked at the end of that reply. exclude: drop it — costs fewer tokens, but every turn after a thinking reply re-reads that whole reply.",
          },
          {
            key: "shellMode",
            label: "Shell mode",
            value: config.shellMode,
            cycle: ["auto", "confirm"],
            hint: "auto: commands run without asking (risky ones still get a confirm prompt). confirm: every shell command needs your approval first.",
          },
          {
            key: "shell",
            label: "Shell",
            value: config.shell,
            cycle: ["bash", "pwsh"],
            hint: "Which shell the shell tool runs commands in: bash (Git Bash) or pwsh (PowerShell). Space or a click switches; the wheel moves the selection.",
          },
          {
            key: "ambiguousWide",
            label: "Wide ambiguous",
            value: config.ambiguousWide ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: draw ambiguous-width characters (emoji, some CJK) two cells wide. Turn it on if the transcript looks misaligned in your font.",
          },
          {
            key: "diffMode",
            label: "Diff layout",
            value: config.diffMode,
            cycle: ["merged", "side-by-side"],
            hint: "How write/edit results draw the file diff: merged = one unified column with red '- ' removals and green '+ ' additions. side-by-side = old text in a left column, new text in a right one. Both layouts prefix every line with its 1-based file line number (merged: the number the row refers to; side-by-side: old on the left, new on the right). Saving it re-draws the whole transcript, past diffs included.",
          },
          {
            key: "mouseCapture",
            label: "Mouse capture",
            value: config.mouseCapture ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: cucode handles clicks, tabs and the wheel. off: your terminal keeps the mouse so native text selection and copy work, but cucode stops reacting to clicks.",
          },
          {
            key: "extendedSessionView",
            label: "Extended session view",
            value: config.extendedSessionView ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on (default): a second bar below the session tabs shows Chat, Stats and this session's shell tabs. off: shell tabs stay in the original header strip.",
          },
          {
            key: "wheelScrollLines",
            label: "Wheel scroll",
            value: String(config.wheelScrollLines),
            numeric: { min: 1, max: 20 },
            hint: "Transcript lines one wheel notch scrolls, up or down (1-20). With this row selected the wheel itself sets the value.",
          },
          {
            key: "userNick",
            label: "User label",
            value: config.userNick,
            hint: "Your display name in the transcript (/nick). Empty keeps the default \"user\"; the label is drawn in a fixed 8-cell column, so long names clip.",
          },
          {
            key: "imageVision",
            label: "Image vision",
            value: config.imageVision ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: reading an image attaches the picture itself to the result so the model analyses its content with its vision tower (needs a multimodal model). off: text-only summary of dimensions and colors.",
          },
          {
            key: "visionLowRes",
            label: "Vision low-res",
            value: config.visionLowRes ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on (faster): the first attach is a small low-res overview, and the model pulls high-res crops of points of interest itself (read_file crop argument). off: every attach goes out at full detail resolution.",
          },
          {
            key: "visionOverviewPx",
            label: "Overview px",
            value: String(config.visionOverviewPx),
            numeric: { min: 128, max: 1536, step: 64 },
            hint: "Long-side pixels of the low-res overview attach when 'Vision low-res' is on (128-1536, default 512). Smaller = faster encode and fewer vision tokens; the model can still pull full-detail crops. The wheel scrolls this row.",
          },
          {
            key: "visionPrompt",
            label: "Vision prompt",
            value: config.visionPrompt,
            hint: "Custom instruction sent with every attached image, replacing the built-in overview/crop wording (/visionprompt). Empty = built-in. Applies to the next image read, no restart needed.",
          },
        ],
      },
      {
        name: "Memory",
        fields: [
          {
            key: "memoryEnabled",
            label: "Memory inject",
            value: config.memoryEnabled ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: cross-session memories (facts, preferences, decisions) are injected into the system prompt so the agent remembers between runs.",
          },
          {
            key: "memoryScope",
            label: "Memory scope",
            value: config.memoryScope,
            cycle: ["local", "global"],
            hint: "local (the default): this folder keeps its own memory database at <folder>/.cucode/memory.db, so what cucode learns about one repository never arrives as a fact about another. global: one shared store for every folder. Chat personas pick their own scope when they are created; this row is the coding agent's.",
          },
          {
            key: "memoryMaxChars",
            label: "Memory chars",
            value: String(config.memoryMaxChars),
            numeric: { min: 0, max: 100_000, step: 100 },
            hint: "Character budget for the injected memory block. Oldest unpinned memories are dropped first when it overflows.",
          },
          {
            key: "memoryManage",
            label: "Records",
            value: "manage…",
            action: "memory",
            hint: "Open the memory manager: browse, view, create, edit and delete the records that get injected into the prompt. Space or a click opens it; Esc returns here.",
          },
          {
            key: "showMemoryOps",
            label: "Memory ops",
            value: config.showMemoryOps ? "show" : "hide",
            cycle: ["show", "hide"],
            hint: "show: remember and recall tool calls, their boxes and results appear in the transcript like any other tool operation. hide (the default): memory operations stay internal and invisible.",
          },
        ],
      },
      {
        name: "Tools",
        fields: toolMenuFields(),
      },
      {
        name: "Skills",
        fields: skillMenuFields(),
      },
      {
        name: "MCP",
        fields: mcpMenuFields(),
      },
      {
        name: "Plugins",
        fields: pluginMenuFields(process.cwd()),
      },
      {
        name: "Debug",
        fields: [
          {
            key: "debugEnabled",
            label: "Debug log",
            value: config.debugEnabled ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: append protocol events to ~/.cucode/debug.log for troubleshooting provider, stream and tool behavior.",
          },
          {
            key: "debugRawSys",
            label: "Sys raw view",
            value: config.debugRawSys ? "on" : "off",
            cycle: ["on", "off"],
            hint: "off (default): the second bar's Sys tab shows system-message content. on: show the complete raw JSON message objects.",
          },
          ...DEBUG_CHANNELS.map((channel): MenuField => ({
            key: "debugChannelState",
            label: channel,
            value: config.debugChannels.includes(channel) ? "on" : "off",
            cycle: ["on", "off"],
            hint: `${DEBUG_CHANNEL_HINTS[channel]} Space or a click toggles; events land in the log only while the debug log above is on.`,
          })),
        ],
      },
      {
        name: "Agent",
        fields: [
          {
            key: "maxSteps",
            label: "Max steps",
            value: config.maxSteps > 0 ? String(config.maxSteps) : "unlimited",
            numeric: {
              min: 1,
              max: 200,
              unlimited: config.maxSteps > 0 ? config.maxSteps : DEFAULT_MAX_STEPS,
            },
            hint: "Hard cap on tool-call rounds per prompt. A turn stops with a notice when it is reached, so a stuck loop cannot run forever. Space toggles 'unlimited' (no cap); typing a number sets the limit again.",
          },
          {
            key: "maxToolCalls",
            label: "Max tool calls",
            value: config.maxToolCalls > 0 ? String(config.maxToolCalls) : "unlimited",
            numeric: {
              min: 1,
              max: 200,
              unlimited: config.maxToolCalls > 0 ? config.maxToolCalls : DEFAULT_MAX_TOOL_CALLS,
            },
            hint: "Cap on individual tool calls inside one assistant step (parallel calls count separately from steps). Space toggles 'unlimited' (no cap); typing a number sets the limit again.",
          },
          {
            key: "maxRepeatedCalls",
            label: "Max repeat",
            value: String(config.maxRepeatedCalls),
            numeric: { min: 1, max: 50 },
            hint: "How many identical consecutive tool calls are tolerated before the agent is nudged to change approach instead of spinning.",
          },
          {
            key: "contextReserve",
            label: "Ctx reserve",
            value: String(config.contextReserve),
            numeric: { min: 0, max: 1_000_000, step: 256 },
            hint: "Tokens kept free for the model's reply. Compaction and request trimming respect this margin so a request never overflows the window.",
          },
          {
            key: "maxToolOutputChars",
            label: "Tool chars",
            value: String(config.maxToolOutputChars),
            numeric: { min: 100, max: 100_000, step: 100 },
            hint: "Tool output longer than this is truncated in the transcript, keeping huge command dumps from eating the context window.",
          },
          {
            key: "maxRetries",
            label: "API retries",
            value: String(config.maxRetries),
            numeric: { min: 0, max: 10 },
            hint: "Automatic retries when a provider request fails (dropped connection, 5xx). 0 disables retrying.",
          },
          {
            key: "temperature",
            label: "Temperature",
            value: String(config.temperature),
            hint: "Sampling temperature sent to the provider. DeepSeek V4.1 Flash's card recommends 1.0; low temperatures push quantized MoE models into repetition loops.",
          },
          {
            key: "topP",
            label: "Top-p",
            value: String(config.topP),
            hint: "Nucleus sampling sent as top_p (0 = omit from the request). The V4.1 card recommends 1.0.",
          },
          {
            key: "repeatPenalty",
            label: "Repeat penalty",
            value: String(config.repeatPenalty),
            hint: "repeat_penalty forwarded to the provider (0 = omit). 1.05-1.15 helps low-bit quants escape verbatim loops; the watchdog also raises it on a retry.",
          },
          {
            key: "topK",
            label: "Top-k",
            value: String(config.topK),
            numeric: { min: 0, max: 1000 },
            hint: "top_k candidate count sent to the provider (0 = omit, leaving the engine's default or its --top-k boot flag in charge). Qwen-line cards pin thinking-mode sampling to top_k 20; setting it here makes that request-side and independent of how the engine was booted.",
          },
          {
            key: "minP",
            label: "Min-p",
            value: String(config.minP),
            hint: "min_p tail cutoff sent to the provider (0 = omit). Drops low-probability tokens the way low-bit quants wander into, independent of the top_p nucleus. The Qwen-line card value is 0, so 0 (omit) is already card-exact.",
          },
          {
            key: "maxReasoningChars",
            label: "Thinking cap",
            value: String(config.maxReasoningChars),
            numeric: { min: 0, max: 200_000, step: 1_000 },
            hint: "Stop a response whose thinking passes this many characters (0 = no cap) and retry once with a nudge. Quantized models degrade in long reasoning first.",
          },
          {
            key: "showReasoning",
            label: "Show thinking",
            value: config.showReasoning ? "show" : "hide",
            cycle: ["show", "hide"],
            hint: "show: the model's thinking appears as collapsible blocks in the transcript. hide: only the answer is shown.",
          },
          {
            key: "thinkingLevel",
            label: "Thinking level",
            value: config.thinkingLevel,
            cycle: ["auto", "none", "low", "medium", "high", "xhigh", "max"],
            hint: "Provider thinking level. auto omits thinking kwargs; none disables thinking; named levels are forwarded as reasoning_effort (detected from provider /props at startup and model change).",
          },
          {
            key: "allowOutsideWorkspace",
            label: "Outside ws",
            value: config.allowOutsideWorkspace ? "on" : "off",
            cycle: ["on", "off"],
            hint:
              "off (default): inside the folder cucode was called for, everything runs free; " +
              "a write outside it stops and asks ([y] once / [a] always this folder / [N] deny), " +
              "and reads outside stay allowed with one notice per new directory. " +
              "on: no boundary prompts at all.",
          },
        ],
      },
    ],
    groupIndex: 0,
    index: 0,
    notice: "",
  };
  for (const record of pluginConfigFields()) {
    const field = refreshPluginConfigField(record.field);
    const group = state.menu.groups.find((g) => g.name === record.group);
    if (group) group.fields.push(field);
    else state.menu.groups.push({ name: record.group, fields: [field] });
  }
  drawNow();
}
export function currentField(): MenuField | undefined {
  const menu = state.menu;
  if (!menu) return undefined;
  const group = menu.groups[menu.groupIndex];
  return group?.fields[menu.index];
}

/** Keep the connection rows in sync while a profile/server switch is cycled. */
function syncProviderMenuFields(): void {
  const menu = state.menu;
  if (!menu) return;
  const fields = menu.groups.flatMap((group) => group.fields);
  const profileField = fields.find((field) => field.key === "providerProfile");
  const serverField = fields.find((field) => field.key === "providerServer");
  if (!profileField || !serverField) return;
  const modelField = fields.find((field) => field.key === "model");
  const urlField = fields.find((field) => field.key === "providerUrl");
  const keyField = fields.find((field) => field.key === "apiKey");
  if (profileField.value === "manual") {
    serverField.value = "manual";
    serverField.cycle = ["manual"];
    if (modelField) modelField.cycle = undefined;
    return;
  }
  const profile = config.providerProfiles.find((candidate) => candidate.id === profileField.value);
  const server = profile?.servers.find((candidate) => candidate.id === serverField.value)
    ?? profile?.servers[0];
  if (!profile || !server) {
    serverField.value = "manual";
    serverField.cycle = ["manual"];
    if (modelField) modelField.cycle = undefined;
    return;
  }
  serverField.value = server.id;
  serverField.cycle = profile.servers.map((candidate) => candidate.id);
  if (modelField) {
    const requested = modelField.value;
    modelField.value = server.models.includes(requested) ? requested : server.models[0] ?? "";
    modelField.cycle = server.models.length ? server.models : undefined;
  }
  if (urlField) urlField.value = server.url;
  if (keyField) keyField.value = server.apiKey;
}

/** Advance a switch field to its next choice (wraps around). */
export function cycleMenuField(field: MenuField): void {
  if (!field.cycle?.length) return;
  const at = field.cycle.indexOf(field.value);
  field.value = field.cycle[(at + 1) % field.cycle.length];
  if (field.key === "providerProfile" || field.key === "providerServer") syncProviderMenuFields();
}

/** Wheel-adjust a numeric field by `dir` steps, clamped to its range. */
export function bumpMenuField(field: MenuField, dir: number): void {
  const num = field.numeric;
  if (!num) return;
  const step = num.step ?? 1;
  const cur = Number(field.value);
  const base = Number.isFinite(cur) ? cur : num.min;
  const next = Math.min(num.max, Math.max(num.min, base + dir * step));
  field.value = String(next);
}

// ---------------------------------------------------------------- prompt editor

/**
 * Open the system-prompt edit window over the config menu. The whole text
 * starts selected, so the window opens ready to copy (Ctrl-C / right-click)
 * or to be replaced by a paste.
 */
export type PromptEditorPurpose = "systemPrompt" | "compactInstructions";

export function openPromptEditor(purpose: PromptEditorPurpose = "systemPrompt"): void {
  const field = state.menu?.groups
    .flatMap((g) => g.fields)
    .find((f) => f.key === purpose);
  if (!field) return;
  state.promptEdit = {
    text: field.value,
    caret: field.value.length,
    anchor: 0,
    scroll: 0,
    purpose,
    title: purpose === "systemPrompt" ? "system prompt" : "compaction instructions",
  };
  drawNow();
}

/** The selected span, or null when only the caret is set. */
export function promptSelection(ed: PromptEditorState): { start: number; end: number } | null {
  if (ed.anchor === null || ed.anchor === ed.caret) return null;
  return {
    start: Math.min(ed.anchor, ed.caret),
    end: Math.max(ed.anchor, ed.caret),
  };
}

/** Wrapped rows of the editor's text, at the width the box renders at. */
export function editorLines(ed: PromptEditorState): PromptLine[] {
  const { textWidth } = promptEditorLayout(cols(), rows());
  return wrapPromptLines(ed.text, textWidth);
}

/**
 * Text offset nearest screen cell (x, y) inside the editor's text area,
 * or null when the point falls outside it. Mirrors how renderScreen stacks
 * the box: header row, `top` blanks, then the box (border first), so the
 * first text row sits at screen row 3 + top (1-based).
 */
export function editorOffsetAt(ed: PromptEditorState, x: number, y: number): number | null {
  const { left, top, textWidth, textRows } = promptEditorLayout(cols(), rows());
  const firstText = 3 + top;
  if (y < firstText || y >= firstText + textRows) return null;
  const lines = editorLines(ed);
  const li = Math.min(ed.scroll + (y - firstText), lines.length - 1);
  const line = lines[li];
  if (!line) return ed.text.length;
  const col = Math.max(0, x - (left + 3));
  return Math.min(line.end, line.start + col);
}

/** Write the editor's text back to the menu row and close the window. */
export function applyPromptEditor(): void {
  const ed = state.promptEdit;
  if (!ed) return;
  const purpose = ed.purpose ?? "systemPrompt";
  const field = state.menu?.groups
    .flatMap((g) => g.fields)
    .find((f) => f.key === purpose);
  if (field) field.value = ed.text;
  state.promptEdit = null;
  const label = purpose === "compactInstructions" ? "Compaction instructions" : "System prompt";
  info(`${label} applied to the menu row. Enter there saves it.`);
  drawNow();
}
// ---------------------------------------------------------------- memory manager

export function openMemoryManager(): void {
  state.memoryPopup = {
    mode: "list",
    records: listMemories(),
    index: 0,
    notice: "",
    editId: null,
    editKind: "note",
    editTitle: "",
    editContent: "",
    editTags: "",
    editPinned: false,
    editField: 2,
  };
  drawNow();
}

export function closeMemoryManager(): void {
  state.memoryPopup = null;
  drawNow();
}

/** Reload the record snapshot after a mutation and clamp the selection. */
export function memoryRefresh(mm: MemoryManagerState, focusId?: number): void {
  mm.records = listMemories();
  if (focusId !== undefined) {
    const at = mm.records.findIndex((r) => r.id === focusId);
    if (at >= 0) mm.index = at;
  }
  if (mm.index >= mm.records.length) mm.index = Math.max(0, mm.records.length - 1);
}

export function memoryStartEdit(mm: MemoryManagerState, rec: MemoryRow | null): void {
  mm.editId = rec ? rec.id : null;
  mm.editKind = rec?.kind ?? "note";
  mm.editTitle = rec?.title ?? "";
  mm.editContent = rec?.content ?? "";
  mm.editTags = rec?.tags ?? "";
  mm.editPinned = rec ? rec.pinned === 1 : false;
  mm.editField = rec ? 1 : 2; // new records focus the (required) content
  mm.mode = "edit";
  mm.notice = "";
  drawNow();
}

export function memorySaveEdit(mm: MemoryManagerState): void {
  const content = mm.editContent.trim();
  if (!content) {
    mm.notice = "Content is required — Tab to the content field.";
    drawNow();
    return;
  }
  try {
    let savedId: number;
    if (mm.editId === null) {
      const rec = addMemory({
        content,
        kind: mm.editKind,
        title: mm.editTitle.trim(),
        tags: mm.editTags,
        pin: mm.editPinned,
      });
      savedId = rec.id;
      mm.notice = `Created #${savedId}.`;
      // New records stay out of the frozen prompt block; they land at the
      // end of the chat instead.
      memorySavedThisSession(state, rec);
    } else {
      updateMemory(mm.editId, {
        kind: mm.editKind,
        title: mm.editTitle.trim(),
        content,
        tags: mm.editTags,
        pinned: mm.editPinned ? 1 : 0,
      });
      savedId = mm.editId;
      mm.notice = `Updated #${savedId}.`;
    }
    mm.mode = "list";
    memoryRefresh(mm, savedId);
    // The injected block changed; the next request must see it.
    applySystemPrompt();
  } catch (err) {
    mm.notice = err instanceof Error ? err.message : String(err);
  }
  drawNow();
}

export function memoryDelete(mm: MemoryManagerState): void {
  const rec = mm.records[mm.index];
  if (!rec) return;
  deleteMemory(rec.id);
  mm.notice = `Deleted #${rec.id}.`;
  mm.mode = "list";
  memoryRefresh(mm);
  applySystemPrompt();
  drawNow();
}

export function memoryPin(mm: MemoryManagerState): void {
  const rec = mm.records[mm.index];
  if (!rec) return;
  setPinned(rec.id, rec.pinned !== 1);
  mm.notice = rec.pinned === 1 ? `Unpinned #${rec.id}.` : `Pinned #${rec.id}.`;
  memoryRefresh(mm, rec.id);
  applySystemPrompt();
  drawNow();
}

export function runMemoryAction(action: "new" | "edit" | "del" | "pin" | "close"): void {
  const mm = state.memoryPopup;
  if (!mm) return;
  switch (action) {
    case "new":
      memoryStartEdit(mm, null);
      break;
    case "edit": {
      const rec = mm.records[mm.index];
      if (rec) memoryStartEdit(mm, rec);
      break;
    }
    case "del":
      memoryDelete(mm);
      break;
    case "pin":
      memoryPin(mm);
      break;
    case "close":
      if (mm.mode === "view") {
        mm.mode = "list";
        drawNow();
      } else {
        closeMemoryManager();
      }
      break;
  }
}

/** Config forms are single-line editors; keep pasted text on one row. */
function menuPasteText(text: string): string {
  return stripControls(text.replace(/\r\n?/g, "\n"))
    .replace(/\n+$/, "")
    .replace(/\n/g, " ");
}

export function handleMemoryKey(key: Key): void {
  const mm = state.memoryPopup;
  if (!mm) return;

  if (key.kind === "esc") {
    if (mm.mode === "edit") {
      mm.mode = "list";
      mm.notice = "Edits discarded.";
      drawNow();
    } else if (mm.mode === "view") {
      mm.mode = "list";
      drawNow();
    } else {
      closeMemoryManager();
    }
    return;
  }

  if (mm.mode === "edit") {
    if (key.kind === "tab") {
      mm.editField = (mm.editField + 1) % 4;
      mm.notice = "";
      drawNow();
      return;
    }
    if (key.kind === "enter" || key.kind === "shift-enter") {
      memorySaveEdit(mm);
      return;
    }
    if (key.kind === "left" || key.kind === "right") {
      const kinds: readonly string[] = MEMORY_KINDS;
      const at = Math.max(0, kinds.indexOf(mm.editKind));
      mm.editKind = kinds[(at + (key.kind === "right" ? 1 : kinds.length - 1)) % kinds.length];
      drawNow();
      return;
    }
    if (key.kind === "paste") {
      const pasted = menuPasteText(key.text);
      if (mm.editField === 1) mm.editTitle += pasted;
      else if (mm.editField === 2) mm.editContent += pasted;
      else if (mm.editField === 3) mm.editTags += pasted;
      mm.notice = "";
      drawNow();
      return;
    }
    if (key.kind === "backspace") {
      if (mm.editField === 1) mm.editTitle = mm.editTitle.slice(0, -1);
      else if (mm.editField === 2) mm.editContent = mm.editContent.slice(0, -1);
      else if (mm.editField === 3) mm.editTags = mm.editTags.slice(0, -1);
      drawNow();
      return;
    }
    if (key.kind === "char") {
      if (mm.editField === 0) {
        // Kind row: p toggles the pin; typing does not edit it.
        if (key.ch === "p") {
          mm.editPinned = !mm.editPinned;
          drawNow();
        }
      } else if (mm.editField === 1) {
        mm.editTitle += key.ch;
        drawNow();
      } else if (mm.editField === 2) {
        mm.editContent += key.ch;
        drawNow();
      } else {
        mm.editTags += key.ch;
        drawNow();
      }
    }
    return;
  }

  // List and view modes.
  const n = mm.records.length;
  if (key.kind === "up" && n > 0) {
    mm.index = (mm.index - 1 + n) % n;
    mm.notice = "";
    drawNow();
    return;
  }
  if (key.kind === "down" && n > 0) {
    mm.index = (mm.index + 1) % n;
    mm.notice = "";
    drawNow();
    return;
  }
  if (key.kind === "enter") {
    if (mm.mode === "list" && mm.records[mm.index]) mm.mode = "view";
    else mm.mode = "list";
    drawNow();
    return;
  }
  if (key.kind !== "char") return;
  const ch = key.ch.toLowerCase();
  if (ch === "n") memoryStartEdit(mm, null);
  else if (ch === "e") {
    const rec = mm.records[mm.index];
    if (rec) memoryStartEdit(mm, rec);
  } else if (ch === "d") memoryDelete(mm);
  else if (ch === "p") memoryPin(mm);
}
export function saveMenu(): void {
  const menu = state.menu;
  if (!menu) return;

  const allFields = menu.groups.flatMap((g) => g.fields);
  const get = (key: MenuField["key"]): string => {
    const field = allFields.find((f) => f.key === key);
    return field?.value ?? "";
  };

  let providerUrl = get("providerUrl").trim();
  let model = get("model").trim();
  let apiKey = get("apiKey");
  let selectedProfile: ProviderProfile | null = null;
  let selectedServer: ProviderServerProfile | null = null;
  let providerProfilesForSave: ProviderProfile[] | null = null;
  const profileField = allFields.find((field) => field.key === "providerProfile");
  const serverField = allFields.find((field) => field.key === "providerServer");
  if (profileField && profileField.value !== "manual") {
    const selectionConfig = {
      ...config,
      providerProfiles: normalizeProviderProfiles(config.providerProfiles),
    } as Config;
    const profile = selectionConfig.providerProfiles.find((candidate) => candidate.id === profileField.value);
    let server = profile?.servers.find((candidate) => candidate.id === serverField?.value)
      ?? profile?.servers[0];
    const modelField = allFields.find((field) => field.key === "model");
    const requestedModel = modelField?.value.trim() ?? "";
    const selectionChanged = profileField.value !== config.activeProviderProfile
      || (config.activeProviderServer !== "" && (serverField?.value ?? "") !== config.activeProviderServer);
    // An empty starter profile can be filled from the current connection the
    // first time it is saved from the menu.
    if (profile && !server && providerUrl && requestedModel) {
      server = { id: "default", name: "Default", url: providerUrl, apiKey, models: [requestedModel] };
      profile.servers.push(server);
    }
    // A profile/server switch loads the saved values. Edits made without
    // changing either selector are written back to that saved server.
    if (profile && server && !selectionChanged) {
      server.url = providerUrl;
      server.apiKey = apiKey;
      if (requestedModel && !modelField?.cycle?.length && !server.models.includes(requestedModel)) {
        server.models.push(requestedModel);
      }
      if (!requestedModel) {
        menu.notice = "Model is required.";
        drawNow();
        return;
      }
    }
    const selectedModel = server?.models.includes(requestedModel) ? requestedModel : server?.models[0];
    const error = selectProviderProfile(selectionConfig, profile?.id ?? profileField.value, server?.id, selectedModel);
    if (error) {
      menu.notice = error;
      drawNow();
      return;
    }
    if (profile && server && selectedModel) {
      selectedProfile = profile;
      selectedServer = server;
      providerProfilesForSave = selectionConfig.providerProfiles;
      providerUrl = selectionConfig.providerUrl;
      apiKey = selectionConfig.apiKey;
      model = selectionConfig.model;
      profileField.value = profile.id;
      if (serverField) {
        serverField.value = server.id;
        serverField.cycle = profile.servers.map((candidate) => candidate.id);
      }
      const urlField = allFields.find((field) => field.key === "providerUrl");
      const keyField = allFields.find((field) => field.key === "apiKey");
      if (urlField) urlField.value = server.url;
      if (keyField) keyField.value = server.apiKey;
      if (modelField) modelField.value = selectedModel;
    }
  }
  const maxContext = Number(get("maxContext").trim());
  const hasCompactFields = allFields.some((field) => field.key === "compactTriggerPercent");
  const compactTrigger = hasCompactFields
    ? Number(get("compactTriggerPercent").trim())
    : config.compactTriggerPercent;
  const compactKeep = hasCompactFields
    ? Number(get("compactKeepTokens").trim())
    : config.compactKeepTokens;
  const compactInstructions = hasCompactFields
    ? get("compactInstructions").trim()
    : config.compactInstructions;
  const showSummaryValue = hasCompactFields
    ? get("compactShowSummary").trim().toLowerCase()
    : config.compactShowSummary
      ? "on"
      : "off";

  if (!providerUrl) {
    menu.notice = "Provider URL is required.";
    drawNow();
    return;
  }
  if (!model) {
    menu.notice = "Model is required.";
    drawNow();
    return;
  }
  const reasoningValue = get("reasoningInContext").trim().toLowerCase();
  const shellModeValue = get("shellMode").trim().toLowerCase();

  if (!Number.isFinite(maxContext) || maxContext <= 0 || !Number.isInteger(maxContext)) {
    menu.notice = "Max context must be a positive integer.";
    drawNow();
    return;
  }
  if (reasoningValue !== "include" && reasoningValue !== "exclude") {
    menu.notice = "Reasoning ctx must be 'include' or 'exclude'.";
    drawNow();
    return;
  }
  if (shellModeValue !== "auto" && shellModeValue !== "confirm") {
    menu.notice = "Shell mode must be 'auto' or 'confirm'.";
    drawNow();
    return;
  }
  const shellValue = get("shell").trim().toLowerCase();
  if (shellValue !== "bash" && shellValue !== "pwsh") {
    menu.notice = "Shell must be 'bash' or 'pwsh'.";
    drawNow();
    return;
  }
  const systemPrompt = get("systemPrompt").trim();
  if (!systemPrompt) {
    menu.notice = "System prompt is required.";
    drawNow();
    return;
  }
  // Same normalization as /nick: single-spaced, empty means the default label.
  const userNick = get("userNick").replace(/\s+/g, " ").trim();
  if (hasCompactFields) {
    if (!Number.isInteger(compactTrigger) || compactTrigger < 1 || compactTrigger > 100) {
      menu.notice = "Compact trigger must be an integer from 1 to 100.";
      drawNow();
      return;
    }
    if (!Number.isInteger(compactKeep) || compactKeep < 1) {
      menu.notice = "Compact keep must be a positive integer.";
      drawNow();
      return;
    }
    if (!compactInstructions) {
      menu.notice = "Compact instructions are required.";
      drawNow();
      return;
    }
    if (showSummaryValue !== "on" && showSummaryValue !== "off") {
      menu.notice = "Show summary must be 'on' or 'off'.";
      drawNow();
      return;
    }
  }
  const memoryValue = get("memoryEnabled").trim().toLowerCase();
  const memoryScopeValue = get("memoryScope").trim().toLowerCase();
  const memoryMaxChars = Number(get("memoryMaxChars").trim());
  const hasMemoryOpsField = allFields.some((field) => field.key === "showMemoryOps");
  const showMemoryOpsValue = hasMemoryOpsField
    ? get("showMemoryOps").trim().toLowerCase()
    : config.showMemoryOps
      ? "show"
      : "hide";
  if (hasMemoryOpsField && showMemoryOpsValue !== "show" && showMemoryOpsValue !== "hide") {
    menu.notice = "Memory ops must be 'show' or 'hide'.";
    drawNow();
    return;
  }

  if (memoryScopeValue !== "local" && memoryScopeValue !== "global") {
    menu.notice = "Memory scope must be 'local' or 'global'.";
    drawNow();
    return;
  }

  if (memoryValue !== "on" && memoryValue !== "off") {
    menu.notice = "Memory inject must be 'on' or 'off'.";
    drawNow();
    return;
  }
  if (!Number.isInteger(memoryMaxChars) || memoryMaxChars < 0) {
    menu.notice = "Memory chars must be a non-negative integer.";
    drawNow();
    return;
  }
  const hasChatMemoryField = allFields.some((field) => field.key === "chatMemoryPolicy");
  const chatMemoryPolicyValue = hasChatMemoryField
    ? get("chatMemoryPolicy").trim().toLowerCase()
    : config.chatMemoryPolicy;
  if (
    hasChatMemoryField &&
    chatMemoryPolicyValue !== "prompts" &&
    chatMemoryPolicyValue !== "both" &&
    chatMemoryPolicyValue !== "off"
  ) {
    menu.notice = "Chat memory policy must be 'prompts', 'both' or 'off'.";
    drawNow();
    return;
  }
  const debugValue = get("debugEnabled").trim().toLowerCase();
  const hasRawSysField = allFields.some((field) => field.key === "debugRawSys");
  const rawSysValue = hasRawSysField
    ? get("debugRawSys").trim().toLowerCase()
    : config.debugRawSys
      ? "on"
      : "off";
  const debugChannels: DebugChannel[] = [];
  for (const field of allFields) {
    if (field.key !== "debugChannelState") continue;
    const value = field.value.trim().toLowerCase();
    if (value !== "on" && value !== "off") {
      menu.notice = `Debug channel "${field.label}" must be on or off.`;
      drawNow();
      return;
    }
    if (value === "on") debugChannels.push(field.label as DebugChannel);
  }

  if (debugValue !== "on" && debugValue !== "off") {
    menu.notice = "Debug log must be 'on' or 'off'.";
    drawNow();
    return;
  }
  if (hasRawSysField && rawSysValue !== "on" && rawSysValue !== "off") {
    menu.notice = "Sys raw view must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const ambiguousValue = get("ambiguousWide").trim().toLowerCase();
  if (ambiguousValue !== "on" && ambiguousValue !== "off") {
    menu.notice = "Wide ambiguous must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const diffValue = get("diffMode").trim().toLowerCase();
  if (diffValue !== "merged" && diffValue !== "side-by-side") {
    menu.notice = "Diff layout must be 'merged' or 'side-by-side'.";
    drawNow();
    return;
  }
  const mouseValue = get("mouseCapture").trim().toLowerCase();
  if (mouseValue !== "on" && mouseValue !== "off") {
    menu.notice = "Mouse capture must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const extendedSessionValue = get("extendedSessionView").trim().toLowerCase();
  if (extendedSessionValue !== "on" && extendedSessionValue !== "off") {
    menu.notice = "Extended session view must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const visionValue = get("imageVision").trim().toLowerCase();
  if (visionValue !== "on" && visionValue !== "off") {
    menu.notice = "Image vision must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const lowresValue = get("visionLowRes").trim().toLowerCase();
  if (lowresValue !== "on" && lowresValue !== "off") {
    menu.notice = "Vision low-res must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const overviewPx = Number(get("visionOverviewPx").trim());
  if (!Number.isInteger(overviewPx) || overviewPx < 128 || overviewPx > 1536) {
    menu.notice = "Overview px must be an integer 128-1536.";
    drawNow();
    return;
  }
  const wheelValue = Number(get("wheelScrollLines").trim());
  if (!Number.isInteger(wheelValue) || wheelValue < 1 || wheelValue > 20) {
    menu.notice = "Wheel scroll must be an integer 1-20.";
    drawNow();
    return;
  }
  // Agent limits: positive integers (retries may also be 0). Max steps and
  // max tool calls additionally accept "unlimited" / 0 = no cap at all.
  const agentInts: [MenuField["key"], string, number, number, boolean?][] = [
    ["maxSteps", "Max steps", 1, Infinity, true],
    ["maxToolCalls", "Max tool calls", 1, Infinity, true],
    ["maxRepeatedCalls", "Max repeat", 1, Infinity],
    ["contextReserve", "Ctx reserve", 1, Infinity],
    ["maxToolOutputChars", "Tool chars", 1, Infinity],
    ["maxRetries", "API retries", 0, Infinity],
    ["maxReasoningChars", "Thinking cap", 0, Infinity],
  ];
  const agentValues = new Map<MenuField["key"], number>();
  for (const [key, label, min, , unlimitedOk] of agentInts) {
    const raw = get(key).trim().toLowerCase();
    if (unlimitedOk && (raw === "unlimited" || raw === "0")) {
      agentValues.set(key, 0);
      continue;
    }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min) {
      menu.notice = `${label} must be an integer >= ${min}${unlimitedOk ? " or 'unlimited'" : ""}.`;
      drawNow();
      return;
    }
    agentValues.set(key, n);
  }
  const temperatureValue = Number(get("temperature").trim());
  if (!Number.isFinite(temperatureValue) || temperatureValue < 0 || temperatureValue > 2) {
    menu.notice = "Temperature must be a number 0-2.";
    drawNow();
    return;
  }
  const topPValue = Number(get("topP").trim());
  if (!Number.isFinite(topPValue) || topPValue < 0 || topPValue > 1) {
    menu.notice = "Top-p must be a number 0-1 (0 = omit).";
    drawNow();
    return;
  }
  const repeatPenaltyValue = Number(get("repeatPenalty").trim());
  if (!Number.isFinite(repeatPenaltyValue) || repeatPenaltyValue < 0 || repeatPenaltyValue > 2) {
    menu.notice = "Repeat penalty must be a number 0-2 (0 = off).";
    drawNow();
    return;
  }
  const topKValue = Number(get("topK").trim());
  if (!Number.isInteger(topKValue) || topKValue < 0 || topKValue > 1000) {
    menu.notice = "Top-k must be an integer 0-1000 (0 = omit).";
    drawNow();
    return;
  }
  const minPValue = Number(get("minP").trim());
  if (!Number.isFinite(minPValue) || minPValue < 0 || minPValue > 1) {
    menu.notice = "Min-p must be a number 0-1 (0 = omit).";
    drawNow();
    return;
  }
  const thinkValue = get("showReasoning").trim().toLowerCase();
  if (thinkValue !== "show" && thinkValue !== "hide") {
    menu.notice = "Show thinking must be 'show' or 'hide'.";
    drawNow();
    return;
  }
  const hasChatThinkField = allFields.some((field) => field.key === "chatShowReasoning");
  const chatThinkValue = hasChatThinkField
    ? get("chatShowReasoning").trim().toLowerCase()
    : config.chatShowReasoning
      ? "show"
      : "hide";
  if (hasChatThinkField && chatThinkValue !== "show" && chatThinkValue !== "hide") {
    menu.notice = "Show thinking in chat must be 'show' or 'hide'.";
    drawNow();
    return;
  }
  const thinkingValue = get("thinkingLevel").trim().toLowerCase();
  const thinkingOk =
    thinkingValue === "auto" ||
    thinkingValue === "none" ||
    ["low", "medium", "high", "xhigh", "max"].includes(thinkingValue) ||
    (/^\d+$/.test(thinkingValue) && Number(thinkingValue) >= 1 && Number(thinkingValue) <= 100);
  if (!thinkingOk) {
    menu.notice = "Thinking level must be auto, none, a detected level, or numeric 1-100.";
    drawNow();
    return;
  }
  const outsideValue = get("allowOutsideWorkspace").trim().toLowerCase();
  if (outsideValue !== "on" && outsideValue !== "off") {
    menu.notice = "Outside ws must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const skillsValue = get("skillsEnabled").trim().toLowerCase();
  if (skillsValue !== "on" && skillsValue !== "off") {
    menu.notice = "Skills index must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const docsValue = get("projectDocsEnabled").trim().toLowerCase();
  if (docsValue !== "on" && docsValue !== "off") {
    menu.notice = "Project docs must be 'on' or 'off'.";
    drawNow();
    return;
  }
  // Skill rows all share the skillState key; the label carries the skill
  // name. Rebuild the whole map from the menu so states of skills that were
  // deleted from disk fall out instead of lingering as orphans.
  const skillStates: Record<string, SkillState> = {};
  for (const field of allFields) {
    if (field.key !== "skillState") continue;
    const state = field.value.trim().toLowerCase();
    if (!(SKILL_STATES as readonly string[]).includes(state)) {
      menu.notice = `Skill "${field.label}" must be enabled, dormant or disabled.`;
      drawNow();
      return;
    }
    skillStates[field.label] = state as SkillState;
  }
  // Tool rows all share the toolState key; the label carries the tool name
  // (same trick as the skill rows). The map is written per name and only holds
  // what differs from the default "on", so the settings file stays readable:
  // a genuine off switch is recorded, and an explicit "on" survives only where
  // it has to override a lower settings layer.
  const toolStates: Record<string, boolean> = {};
  for (const field of allFields) {
    if (field.key !== "toolState") continue;
    const value = field.value.trim().toLowerCase();
    if (value !== "on" && value !== "off") {
      menu.notice = `Tool "${field.label}" must be on or off.`;
      drawNow();
      return;
    }
    if (value === "off") toolStates[field.label] = false;
    else if (config.toolStates[field.label] === false) toolStates[field.label] = true;
  }
  // Plugin rows share the pluginState key; `payload` carries the plugin id
  // while the label stays a readable plugin name. Rebuild the whole map so a
  // plugin folder removed from disk falls out instead of lingering disabled.
  const pluginStates: Record<string, boolean> = {};
  for (const field of allFields) {
    if (field.key !== "pluginState" || field.readonly || !field.payload) continue;
    const value = field.value.trim().toLowerCase();
    if (value !== "on" && value !== "off") {
      menu.notice = `Plugin "${field.label}" must be on or off.`;
      drawNow();
      return;
    }
    pluginStates[field.payload] = value === "on";
  }
  const scopeValue = get("settingsScope").trim().toLowerCase();
  if (scopeValue !== "global" && scopeValue !== "local") {
    menu.notice = "Save location must be 'global' or 'local'.";
    drawNow();
    return;
  }
  // MCP rows share the mcpState key; the label carries the connection name.
  // Clicking a server's pill (or Space on it) already applied and saved the
  // toggle through setMcpEnabled; this loop is the safety net for any row
  // whose value drifted from the entry (hand-edited, restored tab), so the
  // live map and the file agree after a save.
  const mcpToggles = new Map<string, boolean>();
  for (const field of allFields) {
    if (field.key !== "mcpState" || field.readonly) continue;
    const value = field.value.trim().toLowerCase();
    if (value !== "on" && value !== "off") {
      menu.notice = `MCP "${field.label}" must be on or off.`;
      drawNow();
      return;
    }
    mcpToggles.set(field.label, value === "on");
  }
  // Per-tool switches. The row carries the prefixed name the model sees in
  // `payload`, so its label can stay the bare tool name the server gave it.
  const mcpToolStates = { ...config.mcpToolStates };
  for (const field of allFields) {
    if (field.key !== "mcpTool" || field.readonly || !field.payload) continue;
    const value = field.value.trim().toLowerCase();
    if (value !== "on" && value !== "off") {
      menu.notice = `MCP tool "${field.label}" must be on or off.`;
      drawNow();
      return;
    }
    mcpToolStates[field.payload] = value === "on";
  }

  const nextActiveProfile = selectedProfile?.id ?? "";
  const nextActiveServer = selectedServer?.id ?? "";
  const providerChanged = config.providerUrl !== providerUrl
    || config.model !== model
    || config.apiKey !== apiKey
    || config.activeProviderProfile !== nextActiveProfile
    || config.activeProviderServer !== nextActiveServer;
  if (providerProfilesForSave) config.providerProfiles = providerProfilesForSave;
  config.providerUrl = providerUrl;
  config.model = model;
  config.apiKey = apiKey;
  config.activeProviderProfile = nextActiveProfile;
  config.activeProviderServer = nextActiveServer;
  config.maxContext = maxContext;
  config.reasoningInContext = reasoningValue === "include";
  config.shellMode = shellModeValue;
  config.shell = shellValue;
  config.systemPrompt = systemPrompt;
  config.userNick = userNick;
  if (hasCompactFields) {
    config.compactTriggerPercent = compactTrigger;
    config.compactKeepTokens = compactKeep;
    config.compactInstructions = compactInstructions;
    config.compactShowSummary = showSummaryValue === "on";
  }
  config.memoryEnabled = memoryValue === "on";
  config.memoryScope = memoryScopeValue === "global" ? "global" : "local";
  config.memoryMaxChars = memoryMaxChars;
  config.showMemoryOps = showMemoryOpsValue === "show";
  config.chatMemoryPolicy = chatMemoryPolicyValue as "prompts" | "both" | "off";
  config.debugEnabled = debugValue === "on";
  config.debugRawSys = rawSysValue === "on";
  config.debugChannels = debugChannels;
  config.ambiguousWide = ambiguousValue === "on";
  config.diffMode = diffValue as DiffMode;
  config.mcpToolStates = mcpToolStates;
  config.mouseCapture = mouseValue === "on";
  config.extendedSessionView = extendedSessionValue === "on";
  config.imageVision = visionValue === "on";
  config.visionLowRes = lowresValue === "on";
  config.visionOverviewPx = overviewPx;
  config.visionPrompt = get("visionPrompt").trim();
  config.wheelScrollLines = wheelValue;
  config.maxSteps = agentValues.get("maxSteps")!;
  config.maxToolCalls = agentValues.get("maxToolCalls")!;
  config.maxRepeatedCalls = agentValues.get("maxRepeatedCalls")!;
  config.contextReserve = agentValues.get("contextReserve")!;
  config.maxToolOutputChars = agentValues.get("maxToolOutputChars")!;
  config.maxRetries = agentValues.get("maxRetries")!;
  config.maxReasoningChars = agentValues.get("maxReasoningChars")!;
  config.temperature = Math.round(temperatureValue * 100) / 100;
  config.topP = Math.round(topPValue * 100) / 100;
  config.repeatPenalty = Math.round(repeatPenaltyValue * 100) / 100;
  config.topK = topKValue;
  config.minP = Math.round(minPValue * 1000) / 1000;
  config.showReasoning = thinkValue === "show";
  config.chatShowReasoning = chatThinkValue === "show";
  config.thinkingLevel = thinkingValue;
  config.allowOutsideWorkspace = outsideValue === "on";
  config.skillsEnabled = skillsValue === "on";
  config.projectDocsEnabled = docsValue === "on";
  config.skillStates = skillStates;
  const toolsWereOff = disabledToolNames(config);
  config.toolStates = toolStates;
  config.pluginStates = pluginStates;
  config.settingsScope = scopeValue as ConfigScope;
  const savedTo = saveConfig(config);
  setAmbiguousWide(config.ambiguousWide);
  applyMouseCapture();
  // The scope row moves the whole brain, so the store has to follow before the
  // prompt is rebuilt: applySavedSettingsPrompt injects the memory block.
  state.memoryBlockIds = null;
  syncMemoryStore(state);
  applySavedSettingsPrompt(state, toolsWereOff);
  state.tokensUsed = estimateContextTokens(state.messages);

  state.menu = null;
  info(`Config saved to ${savedTo}`);
  // A save to the global file cannot outvote this folder's own layer: say which
  // switches the project file still decides, so "it did not stick" never has to
  // be discovered by hand.
  const overridden = config.settingsScope === "global" ? projectOverrides(config) : [];
  if (overridden.length) {
    info(`In this folder the project settings still decide: ${overridden.join("; ")}. Edit ${projectConfigFile()} to change that.`);
  }
  // A new provider may run a different context window: re-probe it.
  if (providerChanged) {
    void startDeferredStartupDetection(true);
  }
  // MCP switches: connect newly enabled servers, drop disabled ones.
  for (const entry of config.mcpServers) {
    const want = mcpToggles.get(entry.name);
    if (want === undefined || want === entry.enabled) continue;
    entry.enabled = want;
    if (want) connectMcpOne(entry);
    else closeMcpOne(entry.name);
  }
  if (mcpToggles.size) saveConfig(config);
  // Plugin switches can add or remove surfaces, commands, tools, hooks and
  // prompt sections: reload the registry, then rebuild prompts and normalize
  // mode ids that pointed at a surface this save just removed.
  void reloadPlugins(process.cwd())
    .then(() => {
      const blocks = precomputePromptBlocks();
      for (const tab of tabs) {
        tab.cucodeMode = normalizeCucodeMode(tab.cucodeMode);
        applySystemPrompt(tab, true, blocks);
        tab.tokensUsed = estimateContextTokens(tab.messages);
      }
      state.cucodeMode = normalizeCucodeMode(state.cucodeMode);
      requestRender();
    })
    .catch((error) => info(`Plugin reload failed: ${(error as Error).message}`));
}
export function handleMenuKey(key: Key): void {
  const menu = state.menu;
  if (!menu) return;

  if (key.kind === "esc") {
    state.menu = null;
    state.mcpToolsFor = null;
    state.mcpManageFor = null;
    state.mcpForm = null;
    info("Config menu closed. Changes discarded.");
    return;
  }

  if (key.kind === "ctrl-c") {
    if (state.streaming) state.abort?.abort();
    else quit(0);
    return;
  }

  if (key.kind === "ctrl-d") {
    quit(0);
    return;
  }

  if (key.kind === "ctrl-r") {
    recoverQueuedMessage();
    return;
  }

  if (key.kind === "enter") {
    const menuGroup = menu.groups[menu.groupIndex];
    // In the MCP add/edit form Enter is the form's save button: the rows are
    // validated and applied at once, and the view returns to the list (or
    // the manage submenu when a server was edited).
    if (menuGroup?.name === "MCP" && state.mcpForm) {
      menu.notice = saveMcpForm();
      drawNow();
      return;
    }
    // On the MCP tab, Enter on a server row drills into that server's
    // management submenu — the same thing clicking its name does. Enter
    // anywhere else (and on the "add a server…" row) still saves.
    if (menuGroup?.name === "MCP" && !state.mcpToolsFor && !state.mcpManageFor) {
      const sel = menuGroup.fields[menu.index];
      if (sel && sel.key === "mcpState" && !sel.readonly && !sel.action) {
        openMcpManage(sel.payload ?? "");
        drawNow();
        return;
      }
    }
    saveMenu();
    return;
  }

  if (key.kind === "left" || key.kind === "right") {
    const step = key.kind === "right" ? 1 : -1;
    menu.groupIndex = (menu.groupIndex + step + menu.groups.length) % menu.groups.length;
    const group = menu.groups[menu.groupIndex];
    menu.index = group && group.fields.length > 0 ? Math.min(menu.index, group.fields.length - 1) : 0;
    menu.notice = "";
    drawNow();
    return;
  }

  const groupFields = menu.groups[menu.groupIndex]?.fields ?? [];

  if (key.kind === "tab" || key.kind === "down") {
    if (groupFields.length) menu.index = (menu.index + 1) % groupFields.length;
    menu.notice = "";
    drawNow();
    return;
  }

  if (key.kind === "up") {
    if (groupFields.length) menu.index = (menu.index - 1 + groupFields.length) % groupFields.length;
    menu.notice = "";
    drawNow();
    return;
  }

  const field = currentField();
  if (!field) return;

  // The MCP tab answers keys of its own beyond the usual menu ones: a add ·
  // e edit · d delete · r reconnect · t tools, and Space on the "add a
  // server…" / "← servers" rows. Asked before the read-only guard, because
  // those rows are read-only by design and still have to act.
  if (menu.groups[menu.groupIndex]?.name === "MCP" && handleMcpMenuKey(key, field)) {
    drawNow();
    return;
  }

  if (field.readonly) {
    menu.notice = "Read-only info.";
    drawNow();
    return;
  }

  // Button fields (the memory manager row): Space runs the action.
  if (field.action === "memory") {
    if (key.kind === "char" && key.ch === " ") openMemoryManager();
    else {
      menu.notice = "Space or click opens the memory manager.";
      drawNow();
    }
    return;
  }

  // Switch fields: Space (or a click on the row) cycles the choice; the
  // value is never free text, so other typing must not corrupt it.
  if (field.cycle) {
    if (key.kind === "char" && key.ch === " ") {
      cycleMenuField(field);
      menu.notice = "";
    } else {
      menu.notice = "Space or click switches this option.";
    }
    drawNow();
    return;
  }

  // Wall-of-text rows (system prompt and compaction instructions) open the full
  // edit window (pre-selected for copy/paste) instead of editing inline.
  if (field.key === "systemPrompt" || field.key === "compactInstructions") {
    if (key.kind === "char" && key.ch === " ") openPromptEditor(field.key);
    else if (key.kind === "paste") {
      // The editor opens with the old value selected, so paste replaces it
      // just like typing or a bracketed paste inside the editor itself.
      openPromptEditor(field.key);
      const ed = state.promptEdit;
      if (ed) {
        ed.text = stripControls(key.text.replace(/\r\n?/g, "\n"));
        ed.caret = ed.text.length;
        ed.anchor = null;
      }
      menu.notice = "";
      drawNow();
    } else {
      menu.notice = "Space or click opens the prompt editor.";
      drawNow();
    }
    return;
  }

  // Unlimited-capable numeric fields (max steps / max tool calls): Space
  // toggles the number against the word "unlimited" (saved as 0 = no cap);
  // typing a digit switches back to a limit.
  if (field.numeric?.unlimited !== undefined && key.kind === "char" && key.ch === " ") {
    field.value =
      field.value.trim().toLowerCase() === "unlimited"
        ? String(field.numeric.unlimited)
        : "unlimited";
    menu.notice = "";
    drawNow();
    return;
  }

  if (key.kind === "backspace") {
    field.value = field.value.slice(0, -1);
    menu.notice = "";
    drawNow();
  } else if (key.kind === "paste") {
    field.value += menuPasteText(key.text);
    menu.notice = "";
    drawNow();
  } else if (key.kind === "char") {
    field.value += key.ch;
    menu.notice = "";
    drawNow();
  }
}
