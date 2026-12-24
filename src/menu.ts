import { recoverQueuedMessage } from "./dispatch";
import { applySavedSettingsPrompt, applySystemPrompt, memorySavedThisSession, state, tabs } from "./sessions";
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
import { cols, drawNow, rows } from "./render";
import { discoverSkills, skillRoots } from "./skills";
import { startContextDetection, startUpdateCheck, updateCheck, updateText } from "./telemetry";
import { setAmbiguousWide } from "./text";
import { TOOL_DEFINITIONS, disabledToolNames, enabledToolDefinitions } from "./tools";
import type { AgentMode } from "./mode";
import { MemoryManagerState, MenuField, PromptEditorState, PromptLine, promptEditorLayout, renderScreen, wrapPromptLines } from "./ui";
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
export function allToolDefinitions(mode: AgentMode = "build"): ToolDefinition[] {
  return [...enabledToolDefinitions(config, mode), ...mcpToolDefs()];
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
 * Rows for the config menu's MCP tab. Two views share the tab: the server
 * list, and - after `t` on a server - that server's tools, each with its own
 * switch. A server that offers twelve tools rarely has twelve you want, and
 * closing the whole connection to silence one is the wrong trade.
 */
export function mcpMenuFields(): MenuField[] {
  const viewed = state.mcpToolsFor;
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
        ". Space switches the connection on/off, e edits its JSON, d deletes it, r reconnects, t lists its tools (Enter saves).",
    };
  });
  if (!fields.length) {
    fields.push({
      key: "mcpState",
      label: "Servers",
      value: "none yet",
      readonly: true,
      hint: 'No MCP connections configured. a creates one, or Space on "add a server…". A connected server contributes its tools to the model automatically, each with its own switch under t.',
    });
  }
  fields.push({
    key: "mcpState",
    label: "add a server…",
    value: "",
    readonly: true,
    action: "mcpAdd",
    hint: 'Space or click opens a JSON entry to add: {"name": "files", "transport": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/your/folder"], "enabled": true} — or an http server with "url" and optional "headers".',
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

/** Open the JSON editor to add a server. */
export function openMcpAdd(): void {
  state.promptEdit = {
    text: MCP_ADD_TEMPLATE,
    caret: MCP_ADD_TEMPLATE.length,
    anchor: 0,
    scroll: 0,
    purpose: "mcpAdd",
    title: "mcp: new server (JSON)",
  };
  drawNow();
}

/** Open the same window holding one server's current entry. */
export function openMcpEdit(name: string): void {
  const entry = config.mcpServers.find((e) => e.name === name);
  if (!entry) return;
  const text = JSON.stringify(entry, null, 2);
  state.promptEdit = {
    text,
    caret: text.length,
    anchor: 0,
    scroll: 0,
    purpose: "mcpEdit",
    server: name,
    title: `mcp: ${name} (JSON)`,
  };
  drawNow();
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
  refreshMcpRows();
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
  if (key.kind !== "char") return false;
  const ch = key.ch.toLowerCase();
  if (ch === " " && selected.action === "mcpAdd") {
    openMcpAdd();
    return true;
  }
  if (ch === " " && selected.action === "mcpBack") {
    closeMcpTools();
    return true;
  }
  const server = state.mcpToolsFor ?? (selected.key === "mcpState" ? selected.payload ?? "" : "");
  if (ch === "a" && !state.mcpToolsFor) {
    openMcpAdd();
    return true;
  }
  if (!server || selected.readonly) return false;
  if (ch === "e") {
    openMcpEdit(server);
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
  if (ch === "t" && !state.mcpToolsFor) {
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
export function openMenu(): void {
  if (updateCheck.status === "failed") startUpdateCheck();
  // The MCP tab always starts on the server list, wherever it was left.
  state.mcpToolsFor = null;
  state.menu = {
    open: true,
    groups: [
      {
        name: "Connection",
        fields: [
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
            hint: "Model id requested from the provider. It must be a model the server actually has loaded (the /models command lists them).",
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
        name: "Compaction",
        fields: [
          {
            key: "compactTriggerPercent",
            label: "Compact trigger",
            value: String(config.compactTriggerPercent),
            numeric: { min: 1, max: 100 },
            hint:
              "When compaction summarizes older turns away: it fires at exactly this " +
              "percent of the context window, at any window size (1-100). Only a reply " +
              "reserve too tight for the percent moves the edge.",
          },
          {
            key: "compactKeepTokens",
            label: "Compact keep",
            value: String(config.compactKeepTokens),
            numeric: { min: 256, max: 1_000_000, step: 256 },
            hint: "How many tokens of the newest conversation are kept verbatim when a compaction runs. Everything older becomes the summary.",
          },
          {
            key: "compactInstructions",
            label: "Compact instr",
            value: config.compactInstructions,
            hint: "Guidance for the summarizer: what the compacted recap must preserve (task direction, decisions, paths, commands, facts).",
          },
          {
            key: "compactShowSummary",
            label: "Show summary",
            value: config.compactShowSummary ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: after a compaction the generated summary itself lands in the chat as a collapsible box, so you can audit what the model now remembers. The model receives the summary either way; off shows only the token-count notice.",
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
        name: "Debug",
        fields: [
          {
            key: "debugEnabled",
            label: "Debug log",
            value: config.debugEnabled ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: append protocol events to ~/.cucode/debug.log for troubleshooting provider, stream and tool behavior.",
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
    ],
    groupIndex: 0,
    index: 0,
    notice: "",
  };
  drawNow();
}
export function currentField(): MenuField | undefined {
  const menu = state.menu;
  if (!menu) return undefined;
  const group = menu.groups[menu.groupIndex];
  return group?.fields[menu.index];
}

/** Advance a switch field to its next choice (wraps around). */
export function cycleMenuField(field: MenuField): void {
  if (!field.cycle?.length) return;
  const at = field.cycle.indexOf(field.value);
  field.value = field.cycle[(at + 1) % field.cycle.length];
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
export function openPromptEditor(): void {
  const field = state.menu?.groups
    .flatMap((g) => g.fields)
    .find((f) => f.key === "systemPrompt");
  if (!field) return;
  state.promptEdit = {
    text: field.value,
    caret: field.value.length,
    anchor: 0,
    scroll: 0,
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
  if (ed.purpose === "mcpAdd" || ed.purpose === "mcpEdit") {
    const editing = ed.purpose === "mcpEdit" ? ed.server ?? "" : "";
    const { entry, error } = parseMcpEntry(ed.text, editing || undefined);
    if (!entry) {
      // The window stays open with its text intact: losing minutes of typing
      // over a typo in a name is the worse failure.
      info(`MCP entry not applied: ${error ?? "unknown problem"}`);
      drawNow();
      return;
    }
    const at = editing ? config.mcpServers.findIndex((e) => e.name === editing) : -1;
    if (at >= 0) {
      if (editing !== entry.name) closeMcpOne(editing);
      config.mcpServers[at] = entry;
    } else {
      config.mcpServers.push(entry);
    }
    saveConfig(config);
    if (entry.enabled) connectMcpOne(entry);
    else closeMcpOne(entry.name);
    state.promptEdit = null;
    refreshMcpRows();
    info(`MCP "${entry.name}" ${at >= 0 ? "updated" : "added"} (${entry.transport}${entry.enabled ? "" : ", switched off"}).`);
    return;
  }
  const field = state.menu?.groups
    .flatMap((g) => g.fields)
    .find((f) => f.key === "systemPrompt");
  if (field) field.value = ed.text;
  state.promptEdit = null;
  info("System prompt applied to the menu row. Enter there saves it.");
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

  const providerUrl = get("providerUrl").trim();
  const model = get("model").trim();
  const apiKey = get("apiKey");
  const maxContext = Number(get("maxContext").trim());
  const compactTrigger = Number(get("compactTriggerPercent").trim());
  const compactKeep = Number(get("compactKeepTokens").trim());
  const compactInstructions = get("compactInstructions").trim();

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
  const showSummaryValue = get("compactShowSummary").trim().toLowerCase();
  if (showSummaryValue !== "on" && showSummaryValue !== "off") {
    menu.notice = "Show summary must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const memoryValue = get("memoryEnabled").trim().toLowerCase();
  const memoryMaxChars = Number(get("memoryMaxChars").trim());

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
  const debugValue = get("debugEnabled").trim().toLowerCase();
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
  const scopeValue = get("settingsScope").trim().toLowerCase();
  if (scopeValue !== "global" && scopeValue !== "local") {
    menu.notice = "Save location must be 'global' or 'local'.";
    drawNow();
    return;
  }
  // MCP rows share the mcpState key; the label carries the connection name.
  // Space flips enabled; the connect/disconnect happens right after the
  // config is saved so the live map and the file agree.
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

  const providerChanged = config.providerUrl !== providerUrl;
  config.providerUrl = providerUrl;
  config.model = model;
  config.apiKey = apiKey;
  config.maxContext = maxContext;
  config.reasoningInContext = reasoningValue === "include";
  config.shellMode = shellModeValue;
  config.shell = shellValue;
  config.systemPrompt = systemPrompt;
  config.userNick = userNick;
  config.compactTriggerPercent = compactTrigger;
  config.compactKeepTokens = compactKeep;
  config.compactInstructions = compactInstructions;
  config.compactShowSummary = showSummaryValue === "on";
  config.memoryEnabled = memoryValue === "on";
  config.memoryMaxChars = memoryMaxChars;
  config.debugEnabled = debugValue === "on";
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
  config.thinkingLevel = thinkingValue;
  config.allowOutsideWorkspace = outsideValue === "on";
  config.skillsEnabled = skillsValue === "on";
  config.skillStates = skillStates;
  const toolsWereOff = disabledToolNames(config);
  config.toolStates = toolStates;
  config.settingsScope = scopeValue as ConfigScope;
  const savedTo = saveConfig(config);
  setAmbiguousWide(config.ambiguousWide);
  applyMouseCapture();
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
  if (providerChanged) startContextDetection();
  // MCP switches: connect newly enabled servers, drop disabled ones.
  for (const entry of config.mcpServers) {
    const want = mcpToggles.get(entry.name);
    if (want === undefined || want === entry.enabled) continue;
    entry.enabled = want;
    if (want) connectMcpOne(entry);
    else closeMcpOne(entry.name);
  }
  if (mcpToggles.size) saveConfig(config);
}
export function handleMenuKey(key: Key): void {
  const menu = state.menu;
  if (!menu) return;

  if (key.kind === "esc") {
    state.menu = null;
    state.mcpToolsFor = null;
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

  // The system prompt is a wall of text: its row opens the full edit window
  // (pre-selected for copy/paste) instead of editing inline in the row.
  if (field.key === "systemPrompt") {
    if (key.kind === "char" && key.ch === " ") openPromptEditor();
    else {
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
  } else if (key.kind === "char") {
    field.value += key.ch;
    menu.notice = "";
    drawNow();
  }
}
