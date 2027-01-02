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
import type { PersonaProfile } from "./plugins/personaProfiles";
import type { PromptBlocks } from "./sessions";
import type { ToolDefinition } from "./menu";
import type { MenuField } from "./ui";
import * as personaChatModule from "./plugins/personaChat";
import * as contextCompactionModule from "./plugins/contextCompaction";
import * as skillsModule from "./plugins/skills";
import * as providerProfilesModule from "./plugins/providerProfiles";
import * as providerCapabilityModule from "./plugins/providerCapability";
import * as debugLogModule from "./plugins/debugLog";
import * as updatesModule from "./plugins/updates";
import * as subagentsModule from "./plugins/subagents";
import * as mcpClientModule from "./plugins/mcpClient";
import * as memoryModule from "./plugins/memory";
import * as statsViewModule from "./plugins/statsView";
import * as undoPickerModule from "./plugins/undoPicker";
import * as speedStatusModule from "./plugins/speedStatus";
import * as mediaRenderModule from "./plugins/mediaRender";
import * as webServerModule from "./plugins/webServer";
import * as acpServerModule from "./plugins/acpServer";
import type {
  PluginCompaction,
  PluginCompletionProvider,
  PluginMenuAction,
  PluginOverlay,
  PluginProviderContribution,
  PluginSessionView,
  PluginTranscriptRenderer,
} from "./surfaces";
import {
  applyPluginConfigSchemas,
  normalizePluginConfigSchemas,
  pluginConfigSchemasForPlugin,
  registerPluginConfigSchemas,
  removePluginConfigSchemas,
} from "./pluginConfig";
import type { PluginConfigSchema } from "./pluginConfig";
import { registerProtocolEntrypoint, removeProtocolEntrypoints, stopProtocolEntrypoints } from "./protocol";
import type { PluginProtocolEntrypoint } from "./protocol";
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
  registerCompletionRecord,
  registerConfigFieldRecord,
  registerHookRecord,
  registerMenuActionRecord,
  registerOverlayRecord,
  registerProviderRecord,
  registerPromptSectionRecord,
  registerSessionViewRecord,
  registerStatusSegmentRecord,
  registerSurfaceRecord,
  registerToolRecord,
  registerTranscriptRecord,
  removePluginContributions,
  runPluginTool,
  type PluginCommand,
  type PluginConfigContribution,
  type PluginConfigField,
  type PluginConfigFieldsProvider,
  type PluginHookEvent,
  type PluginHookHandler,
  type PluginHookName,
  type PluginHookResult,
  type PluginPromptSection,
  type ResolvedPluginConfigField,
  type PluginStatusSegment,
  type PluginSurface,
  type PluginTool,
  type PluginToolContext,
  startScreenSurfaces,
  stopPluginWorkers,
  surfaceExists,
  surfaceFor,
} from "./surfaces";

export type { PluginHookName, PluginHookEvent, PluginHookHandler, PluginHookResult, PluginCommand, PluginToolContext, PluginTool, PluginPromptSection, PluginStatusSegment, PluginConfigField, PluginConfigFieldsProvider, PluginConfigContribution, ResolvedPluginConfigField, PluginSurface } from "./surfaces";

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
  /** Optional declarative config schema, also accepted from plugin.json. */
  config?: PluginConfigSchema[];
}

export interface PluginModule {
  manifest?: PluginManifest;
  /** Module-exported descriptors are merged with manifest descriptors. */
  config?: PluginConfigSchema[];
  activate(ctx: PluginContext): void;
}

export interface PluginContext {
  pluginId: string;
  /** Live config and workspace are available to external plugins too. */
  readonly config: Config;
  readonly cwd: string;
  readonly state?: AppState;
  registerCommand(command: PluginCommand): void;
  registerSurface(surface: PluginSurface): void;
  registerHook(name: PluginHookName, handler: PluginHookHandler): void;
  registerTool(tool: PluginTool): void;
  registerPromptSection(section: PluginPromptSection): void;
  registerStatusSegment(segment: PluginStatusSegment): void;
  registerConfigField(field: PluginConfigContribution): void;
  registerConfigSchemas(schemas: PluginConfigSchema[] | unknown): void;
  registerMenuAction(action: PluginMenuAction): void;
  registerCompletionProvider(provider: PluginCompletionProvider): void;
  registerOverlay(overlay: PluginOverlay): void;
  registerSessionView(view: PluginSessionView): void;
  registerTranscriptRenderer(renderer: PluginTranscriptRenderer): void;
  registerProtocol(entrypoint: PluginProtocolEntrypoint): void;
  registerProvider(provider: PluginProviderContribution): void;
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
    config: base.config,
  };
}

export interface PluginActivationOptions {
  cwd?: string;
  state?: AppState;
}

function createContext(
  pluginId: string,
  disposers: (() => void)[],
  cwd = process.cwd(),
  state?: AppState,
): PluginContext {
  return {
    pluginId,
    cwd,
    state,
    get config() { return config; },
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
    registerConfigSchemas(schemas) {
      registerPluginConfigSchemas(pluginId, [
        ...pluginConfigSchemasForPlugin(pluginId),
        ...normalizePluginConfigSchemas(schemas),
      ]);
      for (const issue of applyPluginConfigSchemas(config as Record<string, unknown>)) {
        recordPluginError(pluginId, undefined, `config "${issue.key}": ${issue.message}`);
      }
    },
    registerMenuAction(action) {
      registerMenuActionRecord(pluginId, action);
    },
    registerCompletionProvider(provider) {
      registerCompletionRecord(pluginId, provider);
    },
    registerOverlay(overlay) {
      registerOverlayRecord(pluginId, overlay);
    },
    registerSessionView(view) {
      registerSessionViewRecord(pluginId, view);
    },
    registerTranscriptRenderer(renderer) {
      registerTranscriptRecord(pluginId, renderer);
    },
    registerProtocol(entrypoint) {
      registerProtocolEntrypoint({ ...entrypoint, pluginId });
    },
    registerProvider(provider) {
      registerProviderRecord(pluginId, provider);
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
  options: PluginActivationOptions = {},
): void {
  if (activePlugins.has(id)) return;
  const disposers: (() => void)[] = [];
  const ctx = createContext(id, disposers, options.cwd, options.state);
  try {
    const schemas = [...(manifest.config ?? []), ...(module.config ?? [])];
    if (schemas.length) {
      registerPluginConfigSchemas(id, schemas);
      for (const issue of applyPluginConfigSchemas(config as Record<string, unknown>)) {
        recordPluginError(id, path, `config "${issue.key}": ${issue.message}`);
      }
    }
    module.activate(ctx);
  } catch (error) {
    removePluginContributions(id);
    removePluginConfigSchemas(id);
    for (const dispose of disposers) {
      try { dispose(); } catch { /* the activation diagnostic is the useful one */ }
    }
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
  removePluginConfigSchemas(id);
}

export function activePluginIds(): string[] {
  return [...activePlugins.keys()];
}

/** Built-in plugin modules, registered at module load when enabled. */
const BUILTIN_MODULES: Record<string, PluginModule> = {
  "persona-chat": personaChatModule,
  "context-compaction": contextCompactionModule,
  "skills": skillsModule,
  "provider-profiles": providerProfilesModule,
  "provider-capability": providerCapabilityModule,
  "debug-log": debugLogModule,
  "updates": updatesModule,
  "subagents": subagentsModule,
  "mcp-client": mcpClientModule,
  "memory": memoryModule,
  "stats-view": statsViewModule,
  "undo-picker": undoPickerModule,
  "speed-status": speedStatusModule,
  "media-render": mediaRenderModule,
  "web-server": webServerModule,
  "acp-server": acpServerModule,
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

const PLUGIN_SUBCOMMANDS = ["list", "reload", "enable", "disable"] as const;

/** Complete the core /plugins command without importing the composer into the
 * plugin loader (which would create a commands -> dispatch -> composer cycle). */
function pluginCommandCompletions(typed: string, cwd: string): string[] {
  if (!/^plugins\s/i.test(typed)) return [];
  if (/^plugins\s+$/i.test(typed)) {
    return [
      "plugins list",
      "plugins reload",
      "plugins enable ",
      "plugins disable ",
    ];
  }
  const match = /^plugins\s+([A-Za-z]+)(?:\s+(.*))?$/i.exec(typed);
  if (!match) return [];
  const sub = match[1].toLowerCase();
  const hasArguments = match[2] !== undefined;
  if (!hasArguments) {
    return PLUGIN_SUBCOMMANDS
      .filter((candidate) => candidate.startsWith(sub))
      .map((candidate) => `plugins ${candidate}${candidate === "enable" || candidate === "disable" ? " " : ""}`);
  }
  if (sub !== "enable" && sub !== "disable") return [];
  const wanted = (match[2] ?? "").trim().toLowerCase();
  if (wanted.includes(" ")) return [];
  return pluginInfos(cwd)
    .map((entry) => entry.id)
    .filter((id) => id.toLowerCase().startsWith(wanted))
    .map((id) => `plugins ${sub} ${id}`);
}

registerCompletionRecord("cucode-core", {
  id: "plugins",
  complete: ({ typed, cwd }) => pluginCommandCompletions(typed, cwd),
});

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
  let configSchemas: PluginConfigSchema[];
  try {
    configSchemas = normalizePluginConfigSchemas(obj.config);
  } catch (error) {
    recordPluginError(id, join(dir, "plugin.json"), `invalid config schema: ${(error as Error)?.message ?? String(error)}`);
    return null;
  }
  return {
    id,
    name,
    version: typeof obj.version === "string" ? obj.version.trim() : "0.0.0",
    description: typeof obj.description === "string" ? obj.description.trim() : "",
    entry,
    builtIn: false,
    defaultEnabled: typeof obj.defaultEnabled === "boolean" ? obj.defaultEnabled : true,
    config: configSchemas,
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
  const exportedConfig = mod.config ?? (mod.default as Record<string, unknown> | undefined)?.config;
  const configSchemas = normalizePluginConfigSchemas(exportedConfig);
  return { manifest, activate: activate as PluginModule["activate"], config: configSchemas };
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
      activatePlugin(id, module, discovered.manifest, discovered.source, discovered.path, { cwd });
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
  // Rebuild built-in contributions too: a reload is a fresh activation, not a
  // frozen registry entry. This also refreshes dynamically discovered rows.
  for (const id of Object.keys(BUILTIN_MODULES)) deactivatePlugin(id);
  // Built-in plugins: activate when enabled, deactivate when switched off.
  for (const [id, module] of Object.entries(BUILTIN_MODULES)) {
    const manifest = pluginManifestFor(id, module, module.manifest);
    if (pluginEnabled(manifest, config)) {
      if (!activePlugins.has(id)) activatePlugin(id, module, manifest, "builtin", "built-in", { cwd });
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
      activatePlugin(id, module, plugin.manifest, plugin.source, plugin.path, { cwd });
    } catch (error) {
      recordPluginError(id, plugin.entry, `load failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
}

/** Run shutdown hooks and clear every active plugin contribution. */
export function shutdownPlugins(state?: AppState): void {
  invokePluginHook("shutdown", { state });
  if (state) void stopPluginWorkers({ state, config, cwd: process.cwd() });
  void stopProtocolEntrypoints({ config, cwd: process.cwd(), args: process.argv.slice(2) });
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
