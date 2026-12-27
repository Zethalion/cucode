// Surface registry: the contribution store plugins write into and core modules
// read from. Kept separate from plugins.ts so core modules (sessions, commands,
// turn, ui) can consult surfaces without importing the loader and creating a
// module cycle through persona-chat.

import { SLASH_COMMANDS } from "./helptext";
import type { ChatMessage } from "./api";
import type { Config } from "./config";
import type { AppState } from "./main";
import type { AgentMode, CucodeMode } from "./mode";
import type { MemoryStore } from "./memory";
import type { PersonaProfile } from "./personas";
import type { PromptBlocks } from "./sessions";
import type { ToolDefinition } from "./menu";
import type { MenuField } from "./ui";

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
  cucodeMode?: CucodeMode;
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

/** What one compaction attempt produced. */
export interface CompactOutcome {
  messages: ChatMessage[];
  summary: string;
  /** The summarizer could not produce notes; this is why ("" when it did). */
  failure: string;
  /** Messages taken out of the window (0 when nothing was cut). */
  dropped: number;
}

/**
 * Compaction service owned by a plugin. Core turn and command modules consult
 * this contribution instead of importing a hard-coded compaction module; when
 * the plugin is disabled, automatic compaction and the manual commands vanish.
 */
export interface PluginCompaction {
  /** Effective auto-compaction trigger in tokens for this config. */
  triggerTokens(config: Config): number;
  /** Context size the compaction gate checks against. */
  contextTokensGuard(state: AppState): number;
  /** Summarize and cut the conversation. */
  compactMessages(
    messages: ChatMessage[],
    config: Config,
    chatMode?: boolean,
    personaName?: string,
    prompts?: { system: string; user: string },
    signal?: AbortSignal,
  ): Promise<CompactOutcome>;
  /** One honest line about what a compaction did. */
  report(before: number, after: number, outcome: CompactOutcome, label?: string): string;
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

export interface PluginError {
  pluginId?: string;
  path?: string;
  message: string;
}

/** Core code surface: always available, never owned by a plugin. */
export const CODE_SURFACE: PluginSurface = {
  id: "code",
  label: "Code mode",
  description: "files, shell, and tools",
  startScreen: { label: "Code mode", description: "files, shell, and tools" },
  commands: SLASH_COMMANDS,
  toolPolicy: "core",
  toolSwitches: true,
  agentModes: true,
  chatMode: false,
  reasoningKnob: "showReasoning",
  reasoningLabel: "code",
  reasoningVisible: (_state, cfg) => cfg.showReasoning,
  titleInstruction: () =>
    "You title coding-agent sessions. The conversation above is this session. " +
    "Reply with ONLY a short title: 2-6 words, lowercase, no quotes, no trailing punctuation.",
  transcript: (_state, cfg) => ({ assistantName: "cucode", showReasoning: cfg.showReasoning }),
  onEnter: (state) => { state.persona = null; },
  enterMessage: () => "Code mode active — the full cucode coding agent.",
  restorePersona: () => null,
  carryPersona: false,
};

interface CommandRecord { pluginId: string; command: PluginCommand }
interface SurfaceRecord { pluginId: string; surface: PluginSurface }
interface HookRecord { pluginId: string; handler: PluginHookHandler }
interface ToolRecord { pluginId: string; tool: PluginTool }
interface PromptRecord { pluginId: string; section: PluginPromptSection }
interface StatusRecord { pluginId: string; segment: PluginStatusSegment }
interface ConfigFieldRecord { pluginId: string; field: PluginConfigField }
interface CompactionRecord { pluginId: string; compaction: PluginCompaction }

const commands: CommandRecord[] = [];
const surfaces: SurfaceRecord[] = [];
const hooks = new Map<PluginHookName, HookRecord[]>();
const tools: ToolRecord[] = [];
const promptSections: PromptRecord[] = [];
const statusSegments: StatusRecord[] = [];
const configFields: ConfigFieldRecord[] = [];
const compactions: CompactionRecord[] = [];
const errors: PluginError[] = [];

export function recordPluginError(pluginId: string | undefined, path: string | undefined, message: string): void {
  errors.push({ pluginId, path, message });
}

export function pluginErrors(): PluginError[] {
  return [...errors];
}

export function clearPluginErrors(): void {
  errors.length = 0;
}

export function registerCommandRecord(pluginId: string, command: PluginCommand): void {
  commands.push({ pluginId, command });
}

export function registerSurfaceRecord(pluginId: string, surface: PluginSurface): void {
  surfaces.push({ pluginId, surface });
}

export function registerHookRecord(pluginId: string, name: PluginHookName, handler: PluginHookHandler): void {
  const list = hooks.get(name) ?? [];
  list.push({ pluginId, handler });
  hooks.set(name, list);
}

export function registerToolRecord(pluginId: string, tool: PluginTool): void {
  tools.push({ pluginId, tool });
}

export function registerPromptSectionRecord(pluginId: string, section: PluginPromptSection): void {
  promptSections.push({ pluginId, section });
}

export function registerStatusSegmentRecord(pluginId: string, segment: PluginStatusSegment): void {
  statusSegments.push({ pluginId, segment });
}

export function registerConfigFieldRecord(pluginId: string, field: PluginConfigField): void {
  configFields.push({ pluginId, field });
}

export function registerCompactionRecord(pluginId: string, compaction: PluginCompaction): void {
  compactions.push({ pluginId, compaction });
}

/** Remove every contribution a plugin registered. */
export function removePluginContributions(pluginId: string): void {
  const remove = <T extends { pluginId: string }>(list: T[]): void => {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].pluginId === pluginId) list.splice(i, 1);
    }
  };
  remove(commands);
  remove(surfaces);
  remove(tools);
  remove(promptSections);
  remove(statusSegments);
  remove(configFields);
  remove(compactions);
  for (const [name, list] of hooks) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].pluginId === pluginId) list.splice(i, 1);
    }
    if (!list.length) hooks.delete(name);
  }
}

export function pluginSurfaces(): PluginSurface[] {
  return surfaces.map((record) => record.surface);
}

/** The active compaction service, or undefined when its plugin is disabled. */
export function pluginCompaction(): PluginCompaction | undefined {
  return compactions[0]?.compaction;
}

/** The active surface for an id, falling back to the core code surface. */
export function surfaceFor(id: string): PluginSurface | undefined {
  if (id === "code") return CODE_SURFACE;
  return surfaces.find((record) => record.surface.id === id)?.surface;
}

export function surfaceExists(id: string): boolean {
  return id === "code" || surfaces.some((record) => record.surface.id === id);
}

/** Normalize a persisted surface id; unknown ids fall back to code. */
export function normalizeSurfaceId(value: unknown): string {
  const id = typeof value === "string" ? value.trim() : "";
  return surfaceExists(id) ? id : "code";
}

/** Surfaces offered on the startup mode chooser, code first. */
export function startScreenSurfaces(): PluginSurface[] {
  const plugin = pluginSurfaces().filter((surface) => surface.startScreen);
  return [CODE_SURFACE, ...plugin];
}

/** Surface id for a startup chooser row, clamped to the offered list. */
export function startScreenSurfaceId(index: number): string {
  const surfaces = startScreenSurfaces();
  const at = Math.max(0, Math.min(index, surfaces.length - 1));
  return surfaces[at]?.id ?? "code";
}

/** Slash commands offered on a surface: its own list plus plugin commands. */
export function slashCommandsForSurface(surfaceId: string): readonly string[] {
  const surface = surfaceFor(surfaceId);
  const base = surface?.commands ?? SLASH_COMMANDS;
  const plugin = pluginCommandsFor(surfaceId).map((command) => command.name);
  return [...new Set([...base, ...plugin])];
}

export function pluginCommandsFor(surfaceId: string): PluginCommand[] {
  return commands
    .filter((record) => !record.command.surfaces || record.command.surfaces.includes(surfaceId))
    .map((record) => record.command);
}

export function pluginCommandNames(): string[] {
  return commands.map((record) => record.command.name);
}

export function invokePluginHook(name: PluginHookName, event: PluginHookEvent): void {
  const list = hooks.get(name);
  if (!list?.length) return;
  for (const record of list) {
    try {
      const result = record.handler(event);
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch((error) => {
          recordPluginError(record.pluginId, undefined, `hook ${name} failed: ${(error as Error)?.message ?? String(error)}`);
        });
      }
    } catch (error) {
      recordPluginError(record.pluginId, undefined, `hook ${name} failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
}

export function pluginToolDefinitions(surfaceId: string): ToolDefinition[] {
  return tools
    .filter((record) => !record.tool.surfaces || record.tool.surfaces.includes(surfaceId))
    .map((record) => record.tool.definition);
}

export function pluginToolByName(name: string, surfaceId?: string): PluginTool | undefined {
  const record = tools.find((candidate) => {
    if (candidate.tool.definition.function.name !== name) return false;
    const surfaces = candidate.tool.surfaces;
    return !surfaces || !surfaceId || surfaces.includes(surfaceId);
  });
  return record?.tool;
}

export async function runPluginTool(name: string, args: Record<string, unknown>, context: PluginToolContext): Promise<string> {
  const tool = pluginToolByName(name, context.cucodeMode);
  if (!tool) throw new Error(`No plugin tool named "${name}" on this surface.`);
  return await tool.execute(args, context);
}

export function pluginPromptText(surfaceId: string, state: AppState, cfg: Config): string {
  return promptSections
    .filter((record) => !record.section.surfaces || record.section.surfaces.includes(surfaceId))
    .map((record) => record.section.text(state, cfg).trim())
    .filter(Boolean)
    .join("\n\n");
}

export function pluginStatusSegmentTexts(state: AppState, cfg: Config): string[] {
  return statusSegments
    .map((record) => record.segment.text(state, cfg).trim())
    .filter(Boolean);
}

export function pluginConfigFields(): PluginConfigField[] {
  return configFields.map((record) => record.field);
}

