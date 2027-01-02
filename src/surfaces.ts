// Surface registry: the contribution store plugins write into and core modules
// read from. Kept separate from plugins.ts so core modules (sessions, commands,
// turn, ui) can consult surfaces without importing the loader and creating a
// module cycle through persona-chat.

import { SLASH_COMMANDS } from "./helptext";
import type { ChatMessage } from "./api";
import { config as liveConfig, toolEnabled, type Config } from "./config";
import type { AppState } from "./main";
import type { AgentMode, CucodeMode } from "./mode";
import type { MemoryStore } from "./memory";
import type { PersonaProfile } from "./plugins/personaProfiles";
import type { PromptBlocks } from "./sessions";
import type { ToolDefinition } from "./menu";
import type { MenuField } from "./ui";
import { removePluginConfigSchemas } from "./pluginConfig";
import { removeProtocolEntrypoints } from "./protocol";
import type { BatchCapability } from "./plugins/capacity";
import type { ShellJob } from "./shell";
import type { TaskSlots } from "./taskpool";
import type { OutsidePolicy } from "./tools";
import type { SubagentHooks } from "./subagents";
export type { SubagentHooks } from "./subagents";

export type PluginHookName =
  | "startup"
  | "menuOpen"
  | "sessionStart"
  | "promptSubmit"
  | "assistantReply"
  | "turnStart"
  | "turnEnd"
  | "toolCall"
  | "toolResult"
  | "finish"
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

/** Optional decisions returned by an awaitable plugin hook. */
export interface PluginHookResult {
  /** Replacement tool arguments for a `toolCall` hook. */
  args?: Record<string, unknown>;
  /** Replacement tool output for a `toolResult` hook. */
  output?: string;
  /** A reason to refuse the tool call or finish attempt. */
  refusal?: string;
  /** Optional continuation prompt used when a finish is refused. */
  continuation?: string;
}

export type PluginHookHandler = (
  event: PluginHookEvent,
) => void | PluginHookResult | Promise<void | PluginHookResult>;

export interface PluginCommandContext {
  config: Config;
  cwd: string;
  state: AppState;
}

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
  handler: (rest: string, state: AppState, context?: PluginCommandContext) => boolean | void;
}

export interface PluginToolContext {
  config: Config;
  cwd: string;
  state?: AppState;
  mode?: AgentMode;
  cucodeMode?: CucodeMode;
  /** The same background-shell callback used by the built-in shell tool. */
  onShellBackground?: (job: ShellJob) => void;
  /** Workspace permission policy for the active tab or protocol session. */
  outside?: OutsidePolicy;
  /** Selectable question popup; null means the user dismissed it. */
  askUser?: (question: string, options: string[]) => Promise<string | null>;
  /** Shared parallel-task budget for nested plugin work. */
  taskSlots?: TaskSlots;
  /** Last known provider delegation capability, when available. */
  providerCapability?: BatchCapability | null;
  /** Nested tool execution with the same policy and callbacks. */
  runTool?: (
    name: string,
    args: Record<string, unknown> | string,
    options?: { mode?: AgentMode; signal?: AbortSignal },
  ) => Promise<string>;
  signal?: AbortSignal;
  subagent?: SubagentHooks;
}

export interface PluginTool {
  definition: ToolDefinition;
  surfaces?: readonly string[];
  /** Additional predicate beyond the config toolStates switch. */
  enabled?: (context: PluginToolContext) => boolean;
  /** Optional words returned when the predicate refuses execution. */
  disabledMessage?: (context: PluginToolContext) => string | undefined;
  /** Plan mode refuses write tools, including plugin-owned ones. */
  write?: boolean;
  /** Short purpose shown by generic tool metadata rows. */
  purpose?: string;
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
  /** Render in the core status row instead of the trailing plugin segment list. */
  inline?: boolean;
}

export interface PluginConfigField {
  /** Config menu group this row belongs to (e.g. "Memory", "Context"). */
  group: string;
  field: MenuField;
  /** Apply a group of edited rows; return an error message to refuse save. */
  save?: (fields: MenuField[], config: Config) => string | undefined;
  /** Insert a new group before this existing group instead of appending it. */
  before?: string;
  /** Insert this field before an existing field in the group. */
  beforeField?: string;
}

/** A dynamic config-menu contribution, rebuilt whenever the menu opens. */
export interface PluginConfigFieldsProvider {
  group: string;
  fields: (config: Config, cwd: string) => MenuField[];
  save?: (fields: MenuField[], config: Config) => string | undefined;
  /** Insert a new group before this existing group instead of appending it. */
  before?: string;
  /** Insert these fields before an existing field in the group. */
  beforeField?: string;
}

export type PluginConfigContribution = PluginConfigField | PluginConfigFieldsProvider;
export interface ResolvedPluginConfigField {
  group: string;
  field: MenuField;
  before?: string;
  beforeField?: string;
}

/** Shared context for UI contributions. Core owns the state; plugins own only
 * the contribution and its private closure state. */
export interface PluginUiContext {
  state: AppState;
  config: Config;
  cwd: string;
  /** Current render width for views that need to fit their own layout. */
  width?: number;
}

export interface PluginMenuAction {
  id: string;
  handler: (field: MenuField, context: PluginUiContext) => boolean | void;
}

export interface PluginCompletionContext extends PluginUiContext {
  /** Text after the leading slash, including any colon prefix. */
  typed: string;
}

export interface PluginCompletionProvider {
  id: string;
  complete: (context: PluginCompletionContext) => readonly string[];
}

export interface PluginKeyEvent {
  kind: string;
  ch?: string;
  text?: string;
  /** Mouse fields are present when kind is "mouse". */
  button?: number;
  x?: number;
  y?: number;
  press?: boolean;
  motion?: boolean;
}

export type PluginViewLines = string[] | { lines: string[] } | undefined;

/** A plugin-owned overlay. Core dispatches keys and asks for lines only when
 * the overlay is active; no overlay means the existing TUI path runs. */
export interface PluginOverlay {
  id: string;
  open?: (context: PluginUiContext, payload?: unknown) => void;
  close?: (context: PluginUiContext) => void;
  handleKey?: (key: PluginKeyEvent, context: PluginUiContext) => boolean;
  render?: (context: PluginUiContext) => PluginViewLines;
}

/** A full session view, selected by a stable id rather than a core enum. */
export interface PluginSessionView {
  id: string;
  label: string;
  /** Insert this view before an existing core view id instead of appending it. */
  before?: string;
  render: (context: PluginUiContext) => PluginViewLines;
}

export interface PluginTranscriptContext {
  entries: readonly unknown[];
  width: number;
  config: Config;
  view?: unknown;
}

export interface PluginTranscriptRenderer {
  id: string;
  render: (context: PluginTranscriptContext) => PluginViewLines;
}

/** Optional provider capability contribution. Undefined means core probing;
 * null is an explicit "unknown" result and suppresses that fallback. */
export interface PluginWorkerContribution {
  start?: (context: PluginUiContext) => void | Promise<void>;
  stop?: (context: PluginUiContext) => void | Promise<void>;
  status?: (state: AppState, config: Config) => string | undefined;
}

export interface PluginProviderContribution {
  id: string;
  detectCapabilities?: (
    config: Config,
  ) => Promise<BatchCapability | null | undefined> | BatchCapability | null | undefined;
  /** Optional profile/config rows; core profile application remains unchanged. */
  profiles?: (config: Config) => PluginConfigField[];
  /** Optional worker lifecycle and status contribution. */
  worker?: PluginWorkerContribution;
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
  /** Summarize and cut the conversation. `live.tools` is the tool set the
   *  conversation itself sends: with it the notes request rides the live
   *  prompt (same head, same tools) instead of opening a second conversation
   *  the engine has to re-read; without it the summarizer gets a flattened
   *  transcript of its own. */
  compactMessages(
    messages: ChatMessage[],
    config: Config,
    chatMode?: boolean,
    personaName?: string,
    prompts?: { system: string; user: string },
    signal?: AbortSignal,
    live?: { tools: readonly unknown[] },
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
interface ConfigFieldRecord { pluginId: string; field: PluginConfigContribution }
interface CompactionRecord { pluginId: string; compaction: PluginCompaction }
interface MenuActionRecord { pluginId: string; action: PluginMenuAction }
interface CompletionRecord { pluginId: string; provider: PluginCompletionProvider }
interface OverlayRecord { pluginId: string; overlay: PluginOverlay }
interface SessionViewRecord { pluginId: string; view: PluginSessionView }
interface TranscriptRecord { pluginId: string; renderer: PluginTranscriptRenderer }
interface ProviderRecord { pluginId: string; provider: PluginProviderContribution }

const commands: CommandRecord[] = [];
const surfaces: SurfaceRecord[] = [];
const hooks = new Map<PluginHookName, HookRecord[]>();
const tools: ToolRecord[] = [];
const promptSections: PromptRecord[] = [];
const statusSegments: StatusRecord[] = [];
const configFields: ConfigFieldRecord[] = [];
const compactions: CompactionRecord[] = [];
const menuActions: MenuActionRecord[] = [];
const completions: CompletionRecord[] = [];
const overlays: OverlayRecord[] = [];
const sessionViews: SessionViewRecord[] = [];
const transcriptRenderers: TranscriptRecord[] = [];
const providers: ProviderRecord[] = [];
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

export function registerConfigFieldRecord(pluginId: string, field: PluginConfigContribution): void {
  configFields.push({ pluginId, field });
}

export function registerCompactionRecord(pluginId: string, compaction: PluginCompaction): void {
  compactions.push({ pluginId, compaction });
}

export function registerMenuActionRecord(pluginId: string, action: PluginMenuAction): void {
  menuActions.push({ pluginId, action });
}

export function registerCompletionRecord(pluginId: string, provider: PluginCompletionProvider): void {
  completions.push({ pluginId, provider });
}

export function registerOverlayRecord(pluginId: string, overlay: PluginOverlay): void {
  overlays.push({ pluginId, overlay });
}

export function registerSessionViewRecord(pluginId: string, view: PluginSessionView): void {
  sessionViews.push({ pluginId, view });
}

export function registerTranscriptRecord(pluginId: string, renderer: PluginTranscriptRenderer): void {
  transcriptRenderers.push({ pluginId, renderer });
}

export function registerProviderRecord(pluginId: string, provider: PluginProviderContribution): void {
  providers.push({ pluginId, provider });
}

/** Remove every contribution a plugin registered. */
export function removePluginContributions(pluginId: string): void {
  removePluginConfigSchemas(pluginId);
  removeProtocolEntrypoints(pluginId);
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
  remove(menuActions);
  remove(completions);
  remove(overlays);
  remove(sessionViews);
  remove(transcriptRenderers);
  remove(providers);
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

/**
 * Dispatch decision hooks in registration order and await every handler.
 * Notification hooks keep using `invokePluginHook`; core uses this variant for
 * tool and finish decisions so a plugin can transform or refuse before the
 * host continues.
 */
export async function invokePluginHookAsync(
  name: PluginHookName,
  event: PluginHookEvent,
): Promise<PluginHookResult[]> {
  const list = hooks.get(name);
  if (!list?.length) return [];
  const results: PluginHookResult[] = [];
  for (const record of list) {
    try {
      const result = await record.handler(event);
      if (result && typeof result === "object") {
        results.push(result);
        // Decision hooks compose in registration order. Later handlers see
        // replacements made by earlier handlers when the event has that field.
        if (result.args && Object.hasOwn(event, "args")) event.args = result.args;
        if (typeof result.output === "string" && Object.hasOwn(event, "output")) event.output = result.output;
      }
    } catch (error) {
      recordPluginError(record.pluginId, undefined, `hook ${name} failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
  return results;
}

function pluginToolEnabled(record: ToolRecord, context?: PluginToolContext): boolean {
  if (context && !toolEnabled(context.config, record.tool.definition.function.name)) return false;
  if (!context || !record.tool.enabled) return true;
  try { return record.tool.enabled(context); }
  catch (error) {
    recordPluginError(record.pluginId, undefined, `tool ${record.tool.definition.function.name} enable predicate failed: ${(error as Error)?.message ?? String(error)}`);
    return false;
  }
}

export function pluginTools(): PluginTool[] {
  return tools.map((record) => record.tool);
}

export function pluginToolDefinitions(surfaceId: string, context?: PluginToolContext): ToolDefinition[] {
  return tools
    .filter((record) =>
      (!record.tool.surfaces || record.tool.surfaces.includes(surfaceId)) &&
      pluginToolEnabled(record, context),
    )
    .map((record) => record.tool.definition);
}

export function pluginToolByName(name: string, surfaceId?: string, context?: PluginToolContext): PluginTool | undefined {
  const record = tools.find((candidate) => {
    if (candidate.tool.definition.function.name !== name) return false;
    const surfaces = candidate.tool.surfaces;
    return (!surfaces || !surfaceId || surfaces.includes(surfaceId)) && pluginToolEnabled(candidate, context);
  });
  return record?.tool;
}

export async function runPluginTool(name: string, args: Record<string, unknown>, context: PluginToolContext): Promise<string> {
  const record = tools.find((candidate) =>
    candidate.tool.definition.function.name === name &&
    (!candidate.tool.surfaces || !context.cucodeMode || candidate.tool.surfaces.includes(context.cucodeMode)),
  );
  const tool = record?.tool;
  if (!tool || !record) throw new Error(`No plugin tool named "${name}" is enabled on this surface.`);
  if (!pluginToolEnabled(record, context)) {
    const message = tool.disabledMessage?.(context);
    if (message) return message;
    throw new Error(`No plugin tool named "${name}" is enabled on this surface.`);
  }
  return await tool.execute(args, context);
}

export function pluginPromptText(
  surfaceId: string,
  state: AppState,
  cfg: Config,
  options?: { only?: string; except?: string },
): string {
  return promptSections
    .filter((record) => !record.section.surfaces || record.section.surfaces.includes(surfaceId))
    .filter((record) => !options?.only || record.section.id === options.only)
    .filter((record) => record.section.id !== options?.except)
    .map((record) => record.section.text(state, cfg).trim())
    .filter(Boolean)
    .join("\n\n");
}

export function pluginStatusSegmentText(id: string, state: AppState, cfg: Config): string | undefined {
  for (let i = statusSegments.length - 1; i >= 0; i -= 1) {
    const record = statusSegments[i];
    if (record.segment.id !== id) continue;
    try { return record.segment.text(state, cfg); }
    catch (error) {
      recordPluginError(record.pluginId, undefined, `status segment ${id} failed: ${(error as Error)?.message ?? String(error)}`);
      return undefined;
    }
  }
  return undefined;
}

export function pluginStatusSegmentTexts(state: AppState, cfg: Config): string[] {
  const segments = statusSegments
    .filter((record) => !record.segment.inline)
    .map((record) => record.segment.text(state, cfg).trim())
    .filter(Boolean);
  for (let i = providers.length - 1; i >= 0; i -= 1) {
    const record = providers[i];
    const status = record.provider.worker?.status;
    if (!status) continue;
    try {
      const text = status(state, cfg)?.trim();
      if (text) segments.push(text);
    } catch (error) {
      recordPluginError(record.pluginId, undefined, `worker ${record.provider.id} status failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
  return segments;
}

export function pluginConfigFields(): ResolvedPluginConfigField[] {
  const direct = configFields.flatMap((record): ResolvedPluginConfigField[] => {
    const contribution = record.field;
    if ("field" in contribution) {
      return [{ group: contribution.group, field: contribution.field, before: contribution.before, beforeField: contribution.beforeField }];
    }
    try {
      return contribution.fields(liveConfig, process.cwd()).map((field) => ({
        group: contribution.group,
        field,
        before: contribution.before,
        beforeField: contribution.beforeField,
      }));
    } catch (error) {
      recordPluginError(record.pluginId, undefined, `config fields ${contribution.group} failed: ${(error as Error)?.message ?? String(error)}`);
      return [];
    }
  });
  const contributed = providers.flatMap((record) => {
    if (!record.provider.profiles) return [];
    try { return record.provider.profiles(liveConfig); }
    catch (error) {
      recordPluginError(record.pluginId, undefined, `provider profiles ${record.provider.id} failed: ${(error as Error)?.message ?? String(error)}`);
      return [];
    }
  });
  return [...direct, ...contributed];
}

/** Let dynamic config contributions validate and apply a menu save. */
export function pluginConfigSave(fields: MenuField[], config: Config): string | undefined {
  for (const record of configFields) {
    const save = record.field.save;
    if (!save) continue;
    try {
      const error = save(fields, config);
      if (error) return error;
    } catch (error) {
      recordPluginError(record.pluginId, undefined, `config save ${record.field.group} failed: ${(error as Error)?.message ?? String(error)}`);
      return (error as Error)?.message ?? String(error);
    }
  }
  return undefined;
}

/** Start optional worker contributions with the active tab context. */
export async function startPluginWorkers(context: PluginUiContext): Promise<void> {
  for (const record of providers) {
    if (!record.provider.worker?.start) continue;
    try { await record.provider.worker.start(context); }
    catch (error) {
      recordPluginError(record.pluginId, undefined, `worker ${record.provider.id} start failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
}

/** Stop optional worker contributions during plugin shutdown. */
export async function stopPluginWorkers(context: PluginUiContext): Promise<void> {
  // Shutdown can deactivate plugins while a worker stop is awaited. Iterate a
  // snapshot so registry removal cannot invalidate the next record.
  for (const record of [...providers].reverse()) {
    const worker = record.provider.worker;
    if (!worker?.stop) continue;
    try { await worker.stop(context); }
    catch (error) {
      recordPluginError(record.pluginId, undefined, `worker ${record.provider.id} stop failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
}

/** Ask active provider contributions before core's probe fallback. */
export async function pluginProviderCapability(
  config: Config,
): Promise<BatchCapability | null | undefined> {
  for (let i = providers.length - 1; i >= 0; i -= 1) {
    const record = providers[i];
    if (!record.provider.detectCapabilities) continue;
    try {
      const result = await record.provider.detectCapabilities(config);
      if (result !== undefined) return result;
    } catch (error) {
      recordPluginError(record.pluginId, undefined, `provider ${record.provider.id} failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
  return undefined;
}

function viewLines(result: PluginViewLines): string[] | undefined {
  if (!result) return undefined;
  return Array.isArray(result) ? result : result.lines;
}

/** Run a plugin-owned menu button. False means core may use its fallback. */
export function runPluginMenuAction(
  action: string,
  field: MenuField,
  context: PluginUiContext,
): boolean {
  const record = menuActions.find((candidate) => candidate.action.id === action);
  if (!record) return false;
  try {
    return record.action.handler(field, context) !== false;
  } catch (error) {
    recordPluginError(record.pluginId, undefined, `menu action ${action} failed: ${(error as Error)?.message ?? String(error)}`);
    return true;
  }
}

/** Collect and de-duplicate completion candidates from all active providers. */
export function pluginCompletionMatches(typed: string, context: PluginCompletionContext): string[] {
  const matches = new Set<string>();
  for (const record of completions) {
    try {
      for (const match of record.provider.complete({ ...context, typed })) {
        if (typeof match === "string" && match) matches.add(match);
      }
    } catch (error) {
      recordPluginError(record.pluginId, undefined, `completion ${record.provider.id} failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
  return [...matches].sort((a, b) => a.localeCompare(b, "en"));
}

export function pluginSessionViews(): PluginSessionView[] {
  return sessionViews.map((record) => record.view);
}

/** Render a named session view, or undefined when the core fallback owns it. */
export function pluginSessionViewLines(id: string, context: PluginUiContext): string[] | undefined {
  const record = sessionViews.find((candidate) => candidate.view.id === id);
  if (!record) return undefined;
  try { return viewLines(record.view.render(context)); }
  catch (error) {
    recordPluginError(record.pluginId, undefined, `session view ${id} failed: ${(error as Error)?.message ?? String(error)}`);
    return undefined;
  }
}

/** First active transcript renderer which returns a result. */
export function pluginTranscriptLines(context: PluginTranscriptContext): string[] | undefined {
  for (let i = transcriptRenderers.length - 1; i >= 0; i -= 1) {
    const record = transcriptRenderers[i];
    try {
      const lines = viewLines(record.renderer.render(context));
      if (lines) return lines;
    } catch (error) {
      recordPluginError(record.pluginId, undefined, `transcript renderer ${record.renderer.id} failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
  return undefined;
}

export function openPluginOverlay(id: string, context: PluginUiContext, payload?: unknown): boolean {
  const record = overlays.find((candidate) => candidate.overlay.id === id);
  if (!record) return false;
  try { record.overlay.open?.(context, payload); return true; }
  catch (error) {
    recordPluginError(record.pluginId, undefined, `overlay ${id} open failed: ${(error as Error)?.message ?? String(error)}`);
    return true;
  }
}

export function closePluginOverlay(id: string, context: PluginUiContext): boolean {
  const record = overlays.find((candidate) => candidate.overlay.id === id);
  if (!record) return false;
  try { record.overlay.close?.(context); return true; }
  catch (error) {
    recordPluginError(record.pluginId, undefined, `overlay ${id} close failed: ${(error as Error)?.message ?? String(error)}`);
    return true;
  }
}

/** Give open overlays first refusal on a key; false continues core dispatch. */
export function handlePluginOverlayKey(key: PluginKeyEvent, context: PluginUiContext): boolean {
  for (let i = overlays.length - 1; i >= 0; i -= 1) {
    const record = overlays[i];
    if (!record.overlay.handleKey) continue;
    try {
      if (record.overlay.handleKey(key, context)) return true;
    } catch (error) {
      recordPluginError(record.pluginId, undefined, `overlay ${record.overlay.id} key failed: ${(error as Error)?.message ?? String(error)}`);
      return true;
    }
  }
  return false;
}

export function pluginOverlayLines(context: PluginUiContext): string[] | undefined {
  for (let i = overlays.length - 1; i >= 0; i -= 1) {
    const record = overlays[i];
    if (!record.overlay.render) continue;
    try {
      const lines = viewLines(record.overlay.render(context));
      if (lines) return lines;
    } catch (error) {
      recordPluginError(record.pluginId, undefined, `overlay ${record.overlay.id} render failed: ${(error as Error)?.message ?? String(error)}`);
    }
  }
  return undefined;
}

