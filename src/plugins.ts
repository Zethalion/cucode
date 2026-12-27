// Plugin framework: discovery, manifests, activation, and the contribution
// registry that core modules consult.
//
// A plugin is a folder with plugin.json (id, name, entry, defaultEnabled) and
// an entry module exporting `activate(ctx)`. Built-in plugins live beside the
// source and are activated at startup; external plugins are discovered in
// ~/.cucode/plugins and <cwd>/.cucode/plugins (or CUCODE_PLUGIN_DIR) and loaded
// dynamically at startup. A plugin's contributions are tagged with its id, so
// disabling it removes every surface, command, hook, tool, prompt section,
// status segment, config field and compaction service it added.
//
// Core modules ask this registry instead of hard-coding chat: surfaces carry
// the prompt, memory store, tool policy, reasoning knob, title wording,
// compaction wording, status row and transcript view for a top-level mode.
// Persona chat is the built-in `persona-chat` plugin that registers the `chat`
// surface; disabling it leaves cucode with only the core `code` surface.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

import { config } from "./config";
import type { Config } from "./config";
import type { AppState } from "./main";
import type { AgentMode } from "./mode";
import type { MemoryStore } from "./memory";
import type { PersonaProfile } from "./personas";
import type { PromptBlocks } from "./sessions";
import type { ToolDefinition } from "./menu";
import type { MenuField } from "./ui";
import * as personaChatModule from "./plugins/personaChat";
import * as contextCompactionModule from "./plugins/contextCompaction";
import type { PluginCompaction } from "./surfaces";
import {
  CODE_SURFACE,
  clearPluginErrors,
  invokePluginHook,
  pluginCommandNames,
  pluginCommandsFor,
  pluginConfigFields,
  pluginErrors,
  pluginPromptText,
  pluginStatusSegmentTexts,
  pluginSurfaces,
  pluginToolByName,
  pluginToolDefinitions,
  recordPluginError,
  registerCommandRecord,
  registerCompactionRecord,
  registerConfigFieldRecord,
  registerHookRecord,
  registerPromptSectionRecord,
  registerStatusSegmentRecord,
  registerSurfaceRecord,
  registerToolRecord,
  removePluginContributions,
  runPluginTool,
  startScreenSurfaces,
  surfaceExists,
  surfaceFor,
} from "./surfaces";

export type PluginHookName =
  | "sessionStart"
  | "promptSubmit"
  | "assistantReply"
  | "turnStart"
  | "turnEnd"
  | "compaction"
  | "modeSwitch"
  | "configReload"
  | "shutdown";

export interface PluginHookEvent {
  /** The tab the event belongs to, when there is one. */
  state?: AppState;
  /** Free-form payload; each hook documents its own fields. */
  [key: string]: unknown;
}

export type PluginHookHandler = (event: PluginHookEvent) => void | Promise<void>;

export interface PluginCommand {
  /** Command name without the leading slash. */
  name: string;
  description: string;
  /** Surfaces where the command is offered; omitted means every surface. */
  surfaces?: readonly string[];
  /**
   * Handle the command. `rest` is what follows the command name; for colon
   * commands (`/nick:Alice`) it starts with the colon. Return true when the
   * command was handled; false/undefined lets core's built-in handler run.
   */
  handler: (rest: string, state: AppState) => boolean | void;
}

export interface PluginToolContext {
  config: Config;
  cwd: string;
  state?: AppState;
  mode?: AgentMode;
}

export interface PluginTool {
  definition: ToolDefinition;
  surfaces?: readonly string[];
  execute: (args: Record<string, unknown>, context: PluginToolContext) => Promise<string> | string;
}

export interface PluginPromptSection {
  id: string;
  surfaces?: readonly string[];
  text: (state: AppState, config: Config) => string;
}

export interface PluginStatusSegment {
  id: string;
  text: (state: AppState, config: Config) => string;
}

export interface PluginConfigField {
  /** Config menu group this row belongs to (e.g. "Memory", "Context"). */
  group: string;
  field: MenuField;
}

export interface PluginSurface {
  /** Stable surface id, persisted in session records and tabs.json. */
  id: string;
  label: string;
  description: string;
  /** Row shown on the startup mode chooser. */
  startScreen?: { label: string; description: string };
  /** Slash commands available on this surface; omitted means all core commands. */
  commands?: readonly string[];
  /** Help text for /help on this surface; omitted means core's help. */
  helpText?: string;
  /** Tool definitions offered on this surface; omitted means core tools + plugin tools. */
  tools?: (config: Config) => ToolDefinition[];
  /** "core" uses built-in/MCP/plugin tools; "none" refuses every tool. */
  toolPolicy?: "core" | "none";
  /** Whether config tool switches apply to this surface. */
  toolSwitches?: boolean;
  /** Whether plan/build agent modes apply to this surface. */
  agentModes?: boolean;
  /** Wire flag passed to streamChat: hidden thinking is not replayed. */
  chatMode?: boolean;
  /** Build the frozen head system prompt for this surface. */
  systemPrompt?: (state: AppState, config: Config, precomputed?: PromptBlocks) => string;
  /** Memory store chosen for this surface. */
  memoryStore?: (persona: PersonaProfile | null, cwd: string) => MemoryStore;
  /** Memory namespace for /memory commands on this surface. */
  memoryPersona?: (state: AppState) => string;
  /** Whether /memory local|global switches the store on this surface. */
  memoryScopeSwitch?: boolean;
  /** Words shown when /memory local|global is refused on this surface. */
  memoryScopeHint?: (sub: string) => string;
  /** Which config knob /think moves on this surface. */
  reasoningKnob?: "showReasoning" | "chatShowReasoning";
  /** Label /think prints for this surface ("chat" or "code"). */
  reasoningLabel?: string;
  /** Whether reasoning entries are visible on this surface. */
  reasoningVisible?: (state: AppState, config: Config) => boolean;
  /** Auto-title instruction appended to the conversation. */
  titleInstruction?: (state: AppState) => string;
  /** Compaction summarizer prompts for this surface. */
  compaction?: (state: AppState, config: Config) => { system: string; user: string };
  /** Status-row segments replacing core's thinking/shell/mode readouts. */
  status?: (state: AppState, config: Config) => { thinking?: string; shell?: string; mode?: string };
  /** ANSI colour for the mode segment (e.g. magenta for chat). */
  modeColor?: string;
  /** What clicking the mode segment does: flip plan/build or open a chooser. */
  statusClick?: "mode" | "persona";
  /** Speaker label and reasoning visibility for the transcript renderer. */
  transcript?: (state: AppState, config: Config) => { assistantName: string; showReasoning: boolean };
  /** Called when this surface becomes active. */
  onEnter?: (state: AppState) => void;
  /** Status notice shown when entering this surface. */
  enterMessage?: (state: AppState) => string;
  /** Called when this surface is chosen from the startup chooser. */
  onChoose?: (state: AppState) => void;
  /** Activate a named persona on this surface; returns false when unknown. */
  activatePersona?: (state: AppState, name: string) => boolean;
  /** Edit the surface's own prompt (/soul, /system); returns true when handled. */
  editPrompt?: (state: AppState, text: string, command: string) => boolean;
  /** Restore the persona field from a saved session record. */
  restorePersona?: (record: { persona?: string | null }) => string | null;
  /** Whether /new carries the active persona into the new tab. */
  carryPersona?: boolean;
  /** Words returned when a tool is called on a tool-free surface. */
  toolUnavailableMessage?: (name: string) => string;
}

export interface PluginManifest {
  id: string;
  name: string;
  version?: string;
  description?: string;
  /** Entry module path relative to the plugin folder; default index.ts. */
  entry?: string;
  /** Built-in plugins are registered from source rather than discovered. */
  builtIn?: boolean;
  /** Whether the plugin starts enabled when pluginStates has no entry. */
  defaultEnabled?: boolean;
}

export interface PluginModule {
  manifest?: PluginManifest;
  activate(ctx: PluginContext): void;
}

export interface PluginContext {
  pluginId: string;
  registerCommand(command: PluginCommand): void;
  registerSurface(surface: PluginSurface): void;
  registerHook(name: PluginHookName, handler: PluginHookHandler): void;
  registerTool(tool: PluginTool): void;
  registerPromptSection(section: PluginPromptSection): void;
  registerStatusSegment(segment: PluginStatusSegment): void;
  registerConfigField(field: PluginConfigField): void;
  registerCompaction(compaction: PluginCompaction): void;
  onDispose(callback: () => void): void;
  log(message: string): void;
}

export interface PluginError {
  pluginId?: string;
  path?: string;
  message: string;
}

export interface PluginInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  source: "builtin" | "workspace" | "global";
  path: string;
  builtIn: boolean;
  defaultEnabled: boolean;
  enabled: boolean;
  active: boolean;
}

interface ActivePlugin {
  manifest: PluginManifest;
  module: PluginModule;
  source: PluginInfo["source"];
  path: string;
  disposers: (() => void)[];
}

const activePlugins = new Map<string, ActivePlugin>();
const externalModules = new Map<string, PluginModule>();
const externalEntries = new Map<string, string>();

/** True when a manifest is enabled under the current pluginStates config. */
export function pluginEnabled(manifest: PluginManifest, cfg: Config = config): boolean {
  const explicit = cfg.pluginStates?.[manifest.id];
  if (typeof explicit === "boolean") return explicit;
  return manifest.defaultEnabled ?? true;
}

function pluginManifestFor(id: string, module: PluginModule, fallback?: PluginManifest): PluginManifest {
  const exported = module.manifest;
  const base = exported ?? fallback ?? { id, name: id };
  return {
    id: base.id || id,
    name: base.name || id,
    version: base.version ?? "0.0.0",
    description: base.description ?? "",
    entry: base.entry,
    builtIn: base.builtIn ?? false,
    defaultEnabled: base.defaultEnabled ?? true,
  };
}

function createContext(pluginId: string, disposers: (() => void)[]): PluginContext {
  return {
    pluginId,
    registerCommand(command) {
      registerCommandRecord(pluginId, command);
    },
    registerSurface(surface) {
      registerSurfaceRecord(pluginId, surface);
    },
    registerHook(name, handler) {
      registerHookRecord(pluginId, name, handler);
    },
    registerTool(tool) {
      registerToolRecord(pluginId, tool);
    },
    registerPromptSection(section) {
      registerPromptSectionRecord(pluginId, section);
    },
    registerStatusSegment(segment) {
      registerStatusSegmentRecord(pluginId, segment);
    },
    registerConfigField(field) {
      registerConfigFieldRecord(pluginId, field);
    },
    registerCompaction(compaction) {
      registerCompactionRecord(pluginId, compaction);
    },
    onDispose(callback) {
      disposers.push(callback);
    },
    log(message) {
      recordPluginError(pluginId, undefined, message);
    },
  };
}

/** Activate one plugin module and tag every contribution with its id. */
export function activatePlugin(
  id: string,
  module: PluginModule,
  manifest: PluginManifest,
  source: PluginInfo["source"] = "builtin",
  path = "",
): void {
  if (activePlugins.has(id)) return;
  const disposers: (() => void)[] = [];
  const ctx = createContext(id, disposers);
  try {
    module.activate(ctx);
  } catch (error) {
    recordPluginError(id, path, `activation failed: ${(error as Error)?.message ?? String(error)}`);
    return;
  }
  activePlugins.set(id, {
    manifest: pluginManifestFor(id, module, manifest),
    module,
    source,
    path,
    disposers,
  });
}

/** Remove every contribution a plugin registered and run its disposers. */
export function deactivatePlugin(id: string): void {
  const active = activePlugins.get(id);
  if (!active) return;
  removePluginContributions(id);
  for (const dispose of active.disposers) {
    try { dispose(); } catch (error) {
      recordPluginError(id, active.path, `dispose failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
  activePlugins.delete(id);
}

export function activePluginIds(): string[] {
  return [...activePlugins.keys()];
}

/** Built-in plugin modules, registered at module load when enabled. */
const BUILTIN_MODULES: Record<string, PluginModule> = {
  "persona-chat": personaChatModule,
  "context-compaction": contextCompactionModule,
};

let builtinActivated = false;

function activateBuiltinPlugins(): void {
  builtinActivated = true;
  for (const [id, module] of Object.entries(BUILTIN_MODULES)) {
    const manifest = pluginManifestFor(id, module, module.manifest);
    if (pluginEnabled(manifest, config)) {
      activatePlugin(id, module, manifest, "builtin", "built-in");
    } else {
      deactivatePlugin(id);
    }
  }
}

/** Activate built-in plugins once; safe to call before config reload. */
export function ensureBuiltinPluginsActivated(): void {
  if (builtinActivated) return;
  activateBuiltinPlugins();
}

ensureBuiltinPluginsActivated();

// ------------------------------------------------------------- discovery

export interface PluginDirectories {
  global: string;
  workspace: string;
}

export function pluginDirectories(cwd = process.cwd()): PluginDirectories {
  const home = process.env.CUCODE_HOME || homedir();
  const global = process.env.CUCODE_PLUGIN_DIR || join(home, ".cucode", "plugins");
  const workspace = join(cwd, ".cucode", "plugins");
  return { global, workspace };
}

export interface DiscoveredPlugin {
  manifest: PluginManifest;
  source: PluginInfo["source"];
  path: string;
  entry: string;
}

function normalizeManifest(raw: unknown, dir: string): PluginManifest | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === "string" ? obj.id.trim() : "";
  const name = typeof obj.name === "string" ? obj.name.trim() : "";
  if (!id || !name) return null;
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) return null;
  const entry = typeof obj.entry === "string" && obj.entry.trim() ? obj.entry.trim() : "index.ts";
  const resolved = resolve(dir, entry);
  const root = resolve(dir);
  if (resolved !== root && !resolved.startsWith(root + sep)) return null;
  if (!existsSync(resolved)) return null;
  return {
    id,
    name,
    version: typeof obj.version === "string" ? obj.version.trim() : "0.0.0",
    description: typeof obj.description === "string" ? obj.description.trim() : "",
    entry,
    builtIn: false,
    defaultEnabled: typeof obj.defaultEnabled === "boolean" ? obj.defaultEnabled : true,
  };
}

function scanPluginRoot(root: string, source: PluginInfo["source"], seen: Set<string>): DiscoveredPlugin[] {
  const out: DiscoveredPlugin[] = [];
  if (!existsSync(root)) return out;
  let entries: string[];
  try {
    entries = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch (error) {
    recordPluginError(undefined, root, `cannot read plugin folder: ${(error as Error)?.message ?? String(error)}`);
    return out;
  }
  for (const folder of entries) {
    const dir = resolve(root, folder);
    const manifestFile = join(dir, "plugin.json");
    if (!existsSync(manifestFile)) continue;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(manifestFile, "utf8")) as unknown;
    } catch (error) {
      recordPluginError(undefined, manifestFile, `plugin.json is not valid JSON: ${(error as Error)?.message ?? String(error)}`);
      continue;
    }
    const manifest = normalizeManifest(raw, dir);
    if (!manifest) {
      recordPluginError(undefined, manifestFile, "plugin.json needs a valid id, name, and an existing entry file");
      continue;
    }
    if (seen.has(manifest.id)) {
      recordPluginError(manifest.id, manifestFile, `duplicate plugin id "${manifest.id}" skipped`);
      continue;
    }
    seen.add(manifest.id);
    out.push({
      manifest,
      source,
      path: dir,
      entry: resolve(dir, manifest.entry ?? "index.ts"),
    });
  }
  return out;
}

/** Discover external plugins; workspace plugins win over global duplicates. */
export function discoverExternalPlugins(cwd = process.cwd()): DiscoveredPlugin[] {
  const dirs = pluginDirectories(cwd);
  const seen = new Set<string>(Object.keys(BUILTIN_MODULES));
  const workspace = scanPluginRoot(dirs.workspace, "workspace", seen);
  const global = scanPluginRoot(dirs.global, "global", seen);
  return [...workspace, ...global];
}

/** Every plugin known to cucode: built-in and discovered external ones. */
export function pluginInfos(cwd = process.cwd()): PluginInfo[] {
  const out: PluginInfo[] = [];
  for (const [id, module] of Object.entries(BUILTIN_MODULES)) {
    const manifest = pluginManifestFor(id, module, module.manifest);
    out.push({
      id,
      name: manifest.name,
      version: manifest.version ?? "0.0.0",
      description: manifest.description ?? "",
      source: "builtin",
      path: "built-in",
      builtIn: true,
      defaultEnabled: manifest.defaultEnabled ?? true,
      enabled: pluginEnabled(manifest, config),
      active: activePlugins.has(id),
    });
  }
  for (const discovered of discoverExternalPlugins(cwd)) {
    out.push({
      id: discovered.manifest.id,
      name: discovered.manifest.name,
      version: discovered.manifest.version ?? "0.0.0",
      description: discovered.manifest.description ?? "",
      source: discovered.source,
      path: discovered.path,
      builtIn: false,
      defaultEnabled: discovered.manifest.defaultEnabled ?? true,
      enabled: pluginEnabled(discovered.manifest, config),
      active: activePlugins.has(discovered.manifest.id),
    });
  }
  return out;
}

async function importPluginModule(entry: string): Promise<PluginModule> {
  // Bun's ESM import cache is keyed by path and ignores edits on disk, so the
  // external entry is loaded through require after dropping its cache entry:
  // a reload evaluates the edited plugin fresh instead of returning old code.
  const cachedPath = resolve(entry);
  const cache = (require as unknown as { cache?: Record<string, unknown> }).cache;
  if (cache && cachedPath in cache) delete cache[cachedPath];
  if (cache && entry in cache) delete cache[entry];
  const mod = (require as unknown as (id: string) => unknown)(entry) as Record<string, unknown>;
  const candidate = mod.activate ?? (mod.default as Record<string, unknown> | undefined)?.activate;
  const activate = typeof candidate === "function"
    ? candidate
    : typeof mod.default === "function"
      ? mod.default
      : undefined;
  if (typeof activate !== "function") {
    throw new Error("plugin entry must export activate(ctx)");
  }
  const manifest = (mod.manifest ?? (mod.default as Record<string, unknown> | undefined)?.manifest) as PluginManifest | undefined;
  return { manifest, activate: activate as PluginModule["activate"] };
}

/** Load enabled external plugins; built-in plugins are already registered. */
export async function loadPlugins(cwd = process.cwd()): Promise<void> {
  ensureBuiltinPluginsActivated();
  activateBuiltinPlugins();
  for (const discovered of discoverExternalPlugins(cwd)) {
    const id = discovered.manifest.id;
    if (!pluginEnabled(discovered.manifest, config)) {
      deactivatePlugin(id);
      continue;
    }
    if (activePlugins.has(id)) continue;
    try {
      const module = externalModules.get(id) ?? await importPluginModule(discovered.entry);
      externalModules.set(id, module);
      externalEntries.set(id, discovered.entry);
      activatePlugin(id, module, discovered.manifest, discovered.source, discovered.path);
    } catch (error) {
      recordPluginError(id, discovered.entry, `load failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
}

/** Re-read plugin states and manifests, activating/deactivating as needed. */
export async function reloadPlugins(cwd = process.cwd()): Promise<void> {
  clearPluginErrors();
  // External plugin entries are re-imported so code edits on disk land too;
  // built-ins are modules loaded once at startup and keep their identity.
  externalModules.clear();
  externalEntries.clear();
  ensureBuiltinPluginsActivated();
  // Built-in plugins: activate when enabled, deactivate when switched off.
  for (const [id, module] of Object.entries(BUILTIN_MODULES)) {
    const manifest = pluginManifestFor(id, module, module.manifest);
    if (pluginEnabled(manifest, config)) {
      if (!activePlugins.has(id)) activatePlugin(id, module, manifest, "builtin", "built-in");
    } else {
      deactivatePlugin(id);
    }
  }
  const discovered = discoverExternalPlugins(cwd);
  // External plugins are torn down first on reload: even one that stays enabled
  // gets a fresh import of its entry file, so code edits on disk land. Plugins
  // no longer present or switched off simply stay inactive.
  for (const [id, active] of [...activePlugins.entries()]) {
    if (active.source !== "builtin") deactivatePlugin(id);
  }
  for (const plugin of discovered) {
    const id = plugin.manifest.id;
    if (!pluginEnabled(plugin.manifest, config)) continue;
    try {
      const module = externalModules.get(id) ?? await importPluginModule(plugin.entry);
      externalModules.set(id, module);
      externalEntries.set(id, plugin.entry);
      activatePlugin(id, module, plugin.manifest, plugin.source, plugin.path);
    } catch (error) {
      recordPluginError(id, plugin.entry, `load failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
}

/** Run shutdown hooks and clear every active plugin contribution. */
export function shutdownPlugins(state?: AppState): void {
  invokePluginHook("shutdown", { state });
  for (const id of [...activePlugins.keys()]) deactivatePlugin(id);
}

/** Config-menu Plugins tab rows: one switch per plugin plus error diagnostics. */
export function pluginMenuFields(cwd = process.cwd()): MenuField[] {
  const infos = pluginInfos(cwd);
  const fields: MenuField[] = infos.map((info): MenuField => ({
    key: "pluginState",
    label: info.name,
    payload: info.id,
    value: info.enabled ? "on" : "off",
    cycle: ["on", "off"],
    hint:
      `${info.id} · ${info.version} [${info.source}]${info.active ? " · active" : " · not active"}` +
      `${info.description ? ` — ${info.description}` : ""}. Space or click toggles this plugin; Enter saves ` +
      "the switch and reloads plugins, removing every command, tool, surface, hook, prompt section, status segment, " +
      "config field and compaction service it contributed when switched off.",
  }));
  for (const err of pluginErrors()) {
    fields.push({
      key: "pluginState",
      label: err.pluginId ?? "plugin",
      value: "problem",
      readonly: true,
      hint: `${err.message}${err.path ? ` (${err.path})` : ""}`,
    });
  }
  if (!fields.length) {
    fields.push({
      key: "pluginState",
      label: "Plugins",
      value: "none",
      readonly: true,
      hint: "No plugins installed. Built-in ones live beside the source; external folders with plugin.json live in ~/.cucode/plugins or this workspace's .cucode/plugins.",
    });
  }
  return fields;
}

/** Human-readable plugin list for /plugins and the config menu. */
export function pluginListText(cwd = process.cwd()): string {
  const infos = pluginInfos(cwd);
  const lines = infos.map((info) => {
    const state = info.active ? "active" : info.enabled ? "enabled (not loaded)" : "disabled";
    return `  ${info.id}  ${info.name}  ${info.version}  [${info.source}]  ${state}${info.description ? ` — ${info.description}` : ""}`;
  });
  const errs = pluginErrors();
  return [
    `Plugins (${infos.length}):`,
    ...(lines.length ? lines : ["  (none installed)"]),
    ...(errs.length ? ["", "Plugin problems:", ...errs.map((err) => `  ${err.pluginId ?? "?"}: ${err.message}${err.path ? ` (${err.path})` : ""}`)] : []),
    "",
    "Use /plugins enable <id>, /plugins disable <id>, or /plugins reload.",
  ].join("\n");
}

// Seam for tests and embedders: reset external module cache and errors.
export function resetPluginRuntime(): void {
  clearPluginErrors();
  externalModules.clear();
  externalEntries.clear();
  for (const id of [...activePlugins.keys()]) deactivatePlugin(id);
  builtinActivated = false;
  ensureBuiltinPluginsActivated();
  activateBuiltinPlugins();
}
