import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { McpServerConfig } from "./mcp";
import { clearProviderSelection, defaultProviderProfiles, normalizeProviderProfiles, reconcileProviderSelection, type ProviderProfile } from "./providerProfiles";
import { applyPluginConfigSchemas } from "./pluginConfig";

export type ShellChoice = "pwsh" | "bash";
export type ShellMode = "auto" | "confirm";
/**
 * How a file-edit result draws its diff in the transcript:
 * - merged: one unified column, red "- " removals above green "+ " additions.
 * - side-by-side: old text in a left column, new text in a right one, with
 *   the change columns highlighted the same way.
 */
export type DiffMode = "merged" | "side-by-side";

/**
 * Lifecycle of an installed skill. The system prompt keeps three separate
 * compact indexes, one per state; the skill bodies stay on disk until the
 * skill tool loads one on demand.
 * - enabled: offered in the available index, loaded when a task matches.
 * - dormant: idle; loaded only when the user asks for it by name.
 * - disabled: listed for awareness, refused by the skill tool.
 */
export const SKILL_STATES = ["enabled", "dormant", "disabled"] as const;
export type SkillState = (typeof SKILL_STATES)[number];

/**
 * Which file the settings you change are written to. cucode always reads both
 * layers - global first, then the project file on top - so the scope only picks
 * the destination of a save.
 * - global: ~/.cucode/config.json (or $CUCODE_HOME/.cucode/config.json), the
 *   setup shared by every workspace on this machine.
 * - local: <this folder>/.cucode/config.json, so the project carries its own
 *   setup (a pinned model, tools it does not want) for everyone who opens it.
 */
export type ConfigScope = "global" | "local";

export interface Config {
  /** Plugin-owned top-level keys are retained alongside the core schema. */
  [key: string]: unknown;
  providerUrl: string;
  apiKey: string;
  model: string;
  /** Saved provider connections; separate from model-family tuning profiles. */
  providerProfiles: ProviderProfile[];
  /** Active saved profile/server ids, or empty for a manually edited connection. */
  activeProviderProfile: string;
  activeProviderServer: string;
  maxContext: number;
  /**
   * How many conversations the provider decodes at the same time, learned at
   * startup and on provider change (0 = not learned). Work is delegated to a
   * second request only when this is 2 or more, or when it is 1 and
   * providerParked is 2 or more - meaning the server parks this conversation's
   * cache while a worker runs instead of dropping it.
   */
  providerParallel: number;
  /** How many conversations' caches the server parks between turns (0 = none). */
  providerParked: number;
  /** How those numbers were learned: "", "declared", "timed", "declared+timed", "unknown". */
  providerBatchMethod: string;
  shell: ShellChoice;
  systemPrompt: string;
  /**
   * Replay each assistant turn's reasoning channel (`reasoning_content`) to the
   * provider, so a thinking engine's parked KV checkpoint still matches the
   * conversation and it re-reads only the new text. Off means thinking is
   * dropped from the replay, and every turn after a thinking reply re-prefills
   * that whole reply.
   */
  reasoningInContext: boolean;
  showReasoning: boolean;
  /**
   * Chat mode's own thinking visibility. A persona's inner monologue stays
   * hidden by default: chat is a conversation with a person, and a `think`
   * channel in front of them breaks the fiction the SOUL.md is built on.
   * The code surface keeps `showReasoning`; the two are set apart so turning
   * thinking on while debugging an agent does not also expose a persona.
   */
  chatShowReasoning: boolean;
  /**
   * Provider thinking level. "auto" omits thinking kwargs, "none" disables
   * thinking, and named/numeric values are forwarded as reasoning_effort.
   * Detected from provider /props chat_template at startup and model change.
   */
  thinkingLevel: string;
  shellMode: ShellMode;
  allowOutsideWorkspace: boolean;
  maxSteps: number;
  maxToolCalls: number;
  maxRepeatedCalls: number;
  contextReserve: number;
  maxToolOutputChars: number;
  maxRetries: number;
  /**
   * Sampling temperature sent to the provider. DeepSeek V4.1 Flash's card
   * recommends 1.0; low temperatures are what push quantized MoE models
   * into verbatim repetition loops, so the card value is the default.
   */
  temperature: number;
  /**
   * Nucleus sampling forwarded as `top_p` when > 0 (0 = omit from the
   * request). The V4.1 card recommends 1.0.
   */
  topP: number;
  /**
   * `repeat_penalty` forwarded to the provider when > 0 (0 = omit from the
   * request). Local llama.cpp-style engines honor it; it is the cheapest
   * brake on verbatim repetition loops.
   */
  repeatPenalty: number;
  /**
   * `top_k` top-k sampling candidate count, forwarded when > 0 (0 = omit, so
   * the engine's own default or boot flag applies). llama.cpp-style servers
   * accept it per request; Qwen-line cards pin thinking-mode sampling to
   * top_k 20, which the engine otherwise only gets from a --top-k boot flag.
   */
  topK: number;
  /**
   * `min_p` minimum-probability cutoff, forwarded when > 0 (0 = omit; 0 is
   * also the card value, so omitting is equivalent). Prunes the long tail
   * that low-bit quants wander into; independent of the top_p nucleus.
   */
  minP: number;
  /**
   * Abort a response whose thinking stream passes this many characters
   * (0 = no cap). Quantized models degrade in long reasoning first, so a
   * runaway thinking blob is treated as a fault, not as progress.
   */
  maxReasoningChars: number;
  compactTriggerPercent: number;
  /**
   * Strict compaction pin in tokens: when > 0 it IS the trigger (clamped
   * under maxContext minus the reserve), bypassing the percent rule below
   * entirely. Some engines need an absolute number instead - the measured
   * usable ceiling of the window the server actually booted, not a
   * fraction of whatever maxContext says - so model profiles can pin it.
   * The default is 0: fire at exactly compactTriggerPercent of the window.
   */
  compactTriggerTokens: number;
  /** Id of the active model profile ("" = none); see the profiles/*.json files. */
  modelProfileId: string;
  compactKeepTokens: number;
  compactInstructions: string;
  /**
   * Show the generated summary itself in the chat (as a collapsible box)
   * whenever a compaction runs, instead of only the token-count notice.
   */
  compactShowSummary: boolean;
  debugEnabled: boolean;
  /** Show complete JSON messages in the second bar's Sys view. */
  debugRawSys: boolean;
  debugChannels: string[];
  memoryEnabled: boolean;
  /**
   * Show memory tool operations (`remember`, `recall`, their call boxes and
   * results) in the transcript. Hidden by default: these tools are internal
   * machinery the model runs silently.
   */
  showMemoryOps: boolean;
  /**
   * Which store a coding session writes to. "local" (the default) is this
   * folder's own database at `<cwd>/.cucode/memory.db`: what cucode learns
   * about a repository stays with the repository, and a new folder starts with
   * a clean head. "global" is the machine-wide store, one brain across every
   * folder, which is what chat personas use unless they opt out.
   */
  memoryScope: "local" | "global";
  memoryMaxChars: number;
  /**
   * What chat mode auto-saves into the persona's memory namespace:
   * "prompts" saves substantive user prompts only, "both" also saves
   * substantive assistant replies, "off" saves neither.
   */
  chatMemoryPolicy: "prompts" | "both" | "off";
  ambiguousWide: boolean;
  /** How write/edit results show the file diff (see DiffMode). */
  diffMode: DiffMode;
  /**
   * MCP (Model Context Protocol) servers whose tools join the model's tool
   * list: stdio (spawned subprocess) or http(s) (streamable HTTP endpoint).
   * Managed from the config menu's MCP tab or with /mcp.
   */
  mcpServers: McpServerConfig[];
  /**
   * Per-tool switches for MCP servers, keyed by the prefixed name the model
   * sees (`mcp_<server>_<tool>`). A missing entry means on, so a server that
   * gains tools keeps working without a settings edit, and one noisy tool can
   * be turned off without turning off the connection that serves it.
   */
  mcpToolStates: Record<string, boolean>;
  /**
   * Display name for your messages in the transcript (set with /nick).
   * Empty means the default "user".
   */
  userNick: string;
  /** When false, mouse reporting stays off so the terminal's native text
   * selection and right-click copy keep working (clicks/scroll are lost). */
  mouseCapture: boolean;
  /** Show the second, per-session bar with Chat, Stats and shell tabs. */
  extendedSessionView: boolean;
  /** Transcript lines (or a streaming collapsed tool box's rows) one mouse-wheel notch scrolls, up or down (1-20). */
  wheelScrollLines: number;
  /** When true, reading an image file also attaches the picture itself to
   * the tool result (OpenAI image_url part) so the model's vision tower can
   * analyse its content. When false the model only gets the text summary. */
  imageVision: boolean;
  /** Two-phase vision: the first attach is a small low-res overview (fast
   * encode, few vision tokens) and the model pulls high-res crops of the
   * points of interest with read_file's crop argument. When false every
   * attach goes out at full detail resolution. */
  visionLowRes: boolean;
  /** Long-side px of the low-res overview attach (128-1536, default 512).
   * Smaller = faster encode + fewer vision tokens for the first read. */
  visionOverviewPx: number;
  /** Custom instruction sent alongside attached images (replaces the
   * built-in overview/crop wording). Empty = built-in. Set with
   * /visionprompt or the config menu. */
  visionPrompt: string;
  /** When true, a compact index of installed skills (name + description
   * only) rides in the system prompt. Skill bodies are never read at
   * session start — the model pulls one with the skill tool on demand. */
  skillsEnabled: boolean;
  /**
   * When true, AGENTS.md and HANDOVER.md in the workspace root are ingested
   * automatically: AGENTS.md as the rules file (restrictive/permissive),
   * HANDOVER.md as the living work file the model keeps updated during
   * multi-session tasks. Fresh sessions ingest into the system prompt head
   * before the first prompt goes out; once the conversation started, a file
   * change rides to the model as a system message appended at the end of the
   * conversation, so the provider's cached prefix is never disturbed.
   * Code mode only; persona chat surfaces keep their own prompt.
   */
  projectDocsEnabled: boolean;
  /**
   * Per-skill state keyed by skill name; a missing entry means "enabled".
   * Managed from the config menu's Skills tab.
   */
  skillStates: Record<string, SkillState>;
  /**
   * Per-tool switches for the built-in tools, keyed by tool name; a missing
   * entry means "on". A switched-off tool is not listed in the request's tool
   * array AND refuses execution if the model calls it anyway, so the model
   * simply stops seeing it. Managed from the config menu's Tools tab.
   */
  toolStates: Record<string, boolean>;
  /**
   * Where a settings save writes: the global file or this folder's own
   * `.cucode/config.json`. Both layers are always read (the project file
   * wins for the keys it holds); this only picks the write target.
   */
  settingsScope: ConfigScope;
  /**
   * Per-plugin switches keyed by plugin id. A missing entry means the plugin
   * manifest's default (built-in plugins default on, external plugins default
   * on unless their manifest says otherwise). Managed with /plugins and the
   * config menu's Plugins tab.
   */
  pluginStates: Record<string, boolean>;
}

export const DEFAULT_MODEL = "deepseek-v4.1-flash-uncensored-gsq-rco-iq2_xxs";
const DEFAULT_URL = "http://127.0.0.1:8080/v1";
const DEFAULT_MAX_CONTEXT = 262_144;
// Agent-round defaults, also the values a menu "unlimited" toggle falls back
// to when switched back to a number while the saved config is unlimited.
export const DEFAULT_MAX_STEPS = 150;
export const DEFAULT_MAX_TOOL_CALLS = 24;

// The pre-DSML-conflict default, kept so loadConfig can upgrade saved configs
// that still hold it verbatim (a saved prompt the user edited by hand is left
// alone).
const PRE_DSML_PROMPT = [
  "You are cucode, a terminal coding agent for DeepSeek 4.1 Flash.",
  "Plan first. Prefer glob/grep before reading large files, and use edit_file for targeted changes instead of rewriting whole files.",
  "Tool paths are workspace-relative or absolute; omit a directory argument to use the current one.",
  "The memory and skill tools are internal: use them silently and never narrate their mechanics to the user.",
  "Do not repeat identical tool calls. Use tools only when needed, and stop when the task is done.",
  "Keep answers concise, concrete, and easy to follow. Do not emit DSML tags or delimiter fragments.",
].join(" ");

// The default before the next-steps contract, kept so loadConfig can upgrade
// saved configs that still hold it verbatim (a saved prompt the user edited by
// hand is left alone).
const PRE_SUGGESTIONS_PROMPT = [
  "You are cucode, a terminal coding agent for DeepSeek 4.1 Flash.",
  "Plan first. Prefer glob/grep before reading large files, and use edit_file for targeted changes instead of rewriting whole files.",
  "Tool paths are workspace-relative or absolute; omit a directory argument to use the current one.",
  "The memory and skill tools are internal: use them silently and never narrate their mechanics to the user.",
  "Do not repeat identical tool calls. Use tools only when needed, and stop when the task is done.",
  "Keep answers concise, concrete, and easy to follow. Use DSML tags only for tool calls, never in prose; do not emit delimiter fragments elsewhere.",
].join(" ");

// The previous next-steps contract is migrated only when it was saved verbatim;
// a hand-edited prompt is left alone.
const PRE_NEXT_STEPS_CONTRACT_PROMPT = `${PRE_SUGGESTIONS_PROMPT} When a reply needs the user's input or a decision, close it with a framing line such as 'Next steps:' and 2-4 numbered choices of one clause each, so the harness can offer them; when the work is finished, say so plainly and add no such list.`;

const DEFAULT_SYSTEM_PROMPT = [
  "You are cucode, a terminal coding agent for DeepSeek 4.1 Flash.",
  "Plan first. Prefer glob/grep before reading large files, and use edit_file for targeted changes instead of rewriting whole files.",
  "Tool paths are workspace-relative or absolute; omit a directory argument to use the current one.",
  "The memory and skill tools are internal: use them silently and never narrate their mechanics to the user.",
  "Do not repeat identical tool calls. Use tools only when needed, and stop when the task is done.",
  "Keep answers concise, concrete, and easy to follow. Use DSML tags only for tool calls, never in prose; do not emit delimiter fragments elsewhere.",
  "Show the Next steps option window only when the user must provide input or choose a direction for cucode to continue. When that happens, close the reply with a question or explicit choice request followed by 2-4 numbered choices of one clause each, so the harness can offer them. Do not use a bare 'Next steps:' label as an offer, and do not show the window for tasks the user performs themselves or for completed work; when the work is finished, say so plainly and add no such list.",
].join(" ");

// The pre-compaction default, kept only so loadConfig can upgrade saved configs
// that still hold it verbatim (a saved prompt the user edited by hand is left
// alone).
const LEGACY_SYSTEM_PROMPT = [
  "You are cucode, a terminal coding agent for DeepSeek 4.1 Flash.",
  "You can read files, write files, list directories, search with glob/grep, edit files, and run commands with Git Bash or pwsh.",
  "Plan first. Prefer glob/grep before reading large files, and use edit_file for targeted changes instead of rewriting whole files.",
  "Do not repeat identical tool calls. Use tools only when needed, and stop when the task is done.",
  "Keep answers concise, concrete, and easy to follow. Do not emit DSML tags or delimiter fragments.",
].join(" ");

export const CONFIG_DIR = join(process.env.CUCODE_HOME || homedir(), ".cucode");
export const CONFIG_FILE = join(CONFIG_DIR, "config.json");

/** Folder name a workspace uses for its own (project-local) settings file. */
export const PROJECT_CONFIG_DIRNAME = ".cucode";

/**
 * The project-local settings file for a folder: `<folder>/.cucode/config.json`.
 * Read on top of the global file, and the write target when the settings scope
 * is "local". Commit it to the repository to ship a workspace's setup (model
 * choice, tool switches) with the project - but note it holds the API key too,
 * so a project with a hosted provider usually gitignores it.
 */
export function projectConfigFile(cwd: string = process.cwd()): string {
  return join(cwd, PROJECT_CONFIG_DIRNAME, "config.json");
}

/** The file a settings save writes for the config's current scope. */
export function settingsFileFor(config: Config, cwd: string = process.cwd()): string {
  return config.settingsScope === "local" ? projectConfigFile(cwd) : CONFIG_FILE;
}

/** Whether a built-in tool is available: on unless explicitly switched off. */
export function toolEnabled(config: Config, name: string): boolean {
  // Optional chaining on top of the declared type: partial config objects (a
  // test fixture, a profile preview) simply read as "everything on".
  return config.toolStates?.[name] !== false;
}

/**
 * Whether one MCP tool is available: on unless switched off by its prefixed
 * name. The switch is per tool rather than per server because a server that
 * offers twelve tools rarely has twelve you want, and closing the whole
 * connection to silence one is the wrong trade.
 */
export function mcpToolEnabled(config: Config, name: string): boolean {
  return config.mcpToolStates?.[name] !== false;
}

/**
 * The switches this folder's own settings file still decides, in words fit for
 * a notice: keys it pins to a value other than the one in `config`. Saving to
 * the global file cannot outvote the project layer, so a caller that just saved
 * globally uses this to say which rows will not appear to stick.
 */
export function projectOverrides(config: Config, cwd: string = process.cwd()): string[] {
  const file = projectConfigFile(cwd);
  if (file === CONFIG_FILE || !existsSync(file)) return [];
  let saved: Partial<Config>;
  try {
    saved = JSON.parse(readFileSync(file, "utf8")) as Partial<Config>;
  } catch {
    return [];
  }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return [];
  const notes: string[] = [];
  if (saved.toolStates && typeof saved.toolStates === "object" && !Array.isArray(saved.toolStates)) {
    for (const [name, on] of Object.entries(saved.toolStates as Record<string, unknown>)) {
      if (typeof on === "boolean" && on !== toolEnabled(config, name)) {
        notes.push(`tool "${name}" stays ${on ? "on" : "off"}`);
      }
    }
  }
  if (
    (saved.settingsScope === "global" || saved.settingsScope === "local") &&
    saved.settingsScope !== config.settingsScope
  ) {
    notes.push(`the save location stays ${saved.settingsScope}`);
  }
  return notes;
}

const DEFAULTS: Config = {
  providerUrl: DEFAULT_URL,
  apiKey: "",
  model: DEFAULT_MODEL,
  providerProfiles: defaultProviderProfiles(DEFAULT_URL, DEFAULT_MODEL),
  activeProviderProfile: "",
  activeProviderServer: "",
  maxContext: DEFAULT_MAX_CONTEXT,
  providerParallel: 0,
  providerParked: 0,
  providerBatchMethod: "",
  shell: "bash",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  reasoningInContext: true,
  showReasoning: false,
  chatShowReasoning: false,
  thinkingLevel: "auto",
  shellMode: "auto",
  allowOutsideWorkspace: false,
  maxSteps: DEFAULT_MAX_STEPS,
  maxToolCalls: DEFAULT_MAX_TOOL_CALLS,
  maxRepeatedCalls: 3,
  contextReserve: 2_048,
  maxToolOutputChars: 6_000,
  maxRetries: 2,
  temperature: 1.0,
  topP: 1.0,
  repeatPenalty: 0,
  topK: 0,
  minP: 0,
  maxReasoningChars: 24_000,
  compactTriggerPercent: 80,
  compactTriggerTokens: 0,
  modelProfileId: "",
  compactKeepTokens: 8_192,
  compactInstructions:
    "Keep the current task direction, decisions, file paths, commands, and important facts. Drop redundant chatter and repeated tool output.",
  compactShowSummary: true,
  debugEnabled: false,
  debugRawSys: false,
  debugChannels: ["api", "stream", "tool", "compaction", "queue", "turn", "session"],
  memoryEnabled: true,
  showMemoryOps: false,
  memoryScope: "local",
  memoryMaxChars: 4_000,
  chatMemoryPolicy: "prompts",
  ambiguousWide: false,
  diffMode: "merged",
  mcpServers: [],
  mcpToolStates: {},
  userNick: "",
  mouseCapture: true,
  extendedSessionView: true,
  wheelScrollLines: 3,
  imageVision: true,
  visionLowRes: true,
  visionOverviewPx: 512,
  visionPrompt: "",
  skillsEnabled: true,
  projectDocsEnabled: true,
  skillStates: {},
  toolStates: {},
  settingsScope: "global",
  pluginStates: {},
};

function envBool(name: string, fallback: boolean): boolean {
  const value = process.env[name];
  if (value === undefined) return fallback;
  if (/^(1|true|yes|include|on)$/i.test(value)) return true;
  if (/^(0|false|no|exclude|off)$/i.test(value)) return false;
  return fallback;
}

function envNumber(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined) return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

/** Like envNumber but 0 and the word "unlimited" are accepted (0 = no cap). */
function envLimit(name: string, fallback: number): number {
  const value = process.env[name];
  if (value === undefined) return fallback;
  if (value.trim().toLowerCase() === "unlimited") return 0;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

/**
 * Effective auto-compaction trigger in tokens. An explicit pin
 * (compactTriggerTokens > 0, e.g. from a model profile) wins outright.
 * Otherwise the trigger is exactly the configured percent of the window:
 * what `compactTriggerPercent` says is when compaction runs, at every
 * window size - a 524k window at 80% compacts at 419,430, not near the
 * edge. Always clamped to leave at least contextReserve tokens for the
 * reply, which is the only case where the set percent is not the answer.
 */
export function compactTriggerTokensFor(cfg: {
  maxContext: number;
  compactTriggerPercent: number;
  compactTriggerTokens: number;
  contextReserve: number;
}): number {
  const w = Math.max(1, Math.floor(cfg.maxContext));
  const reserve = Math.max(1, Math.floor(cfg.contextReserve));
  if (cfg.compactTriggerTokens > 0) {
    return Math.max(1, Math.min(Math.floor(cfg.compactTriggerTokens), w - reserve));
  }
  const percent = Math.max(1, Math.min(100, Math.floor(cfg.compactTriggerPercent)));
  return Math.max(1, Math.min(Math.floor((w * percent) / 100), w - reserve));
}

/**
 * Layer one saved settings file onto `config`: every recognized key it holds
 * wins over the value already in place, and anything unknown or malformed
 * keeps the value from the layer below. That is what makes a project-local
 * file a genuine override: it only needs the keys this workspace cares about.
 */
function applyConfigFile(config: Config, file: string): void {
  if (!existsSync(file)) return;
  let saved: Partial<Config>;
  try {
    saved = JSON.parse(readFileSync(file, "utf8")) as Partial<Config>;
  } catch {
    // Deliberately quiet: the startup gate (configFileProblem below) refuses
    // to run on a broken file, so reaching this catch means a mid-session
    // reload raced a half-written save. The reporter there owns the
    // user-facing words.
    return;
  }
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;

  if (typeof saved.providerUrl === "string" && saved.providerUrl.trim()) config.providerUrl = saved.providerUrl.trim();
  if (typeof saved.apiKey === "string") config.apiKey = saved.apiKey;
  if (typeof saved.model === "string" && saved.model.trim()) config.model = saved.model.trim();
  if (Array.isArray(saved.providerProfiles)) {
    config.providerProfiles = normalizeProviderProfiles(saved.providerProfiles);
  }
  if (typeof saved.activeProviderProfile === "string") {
    config.activeProviderProfile = saved.activeProviderProfile;
  }
  if (typeof saved.activeProviderServer === "string") {
    config.activeProviderServer = saved.activeProviderServer;
  }
  if (typeof saved.maxContext === "number" && Number.isFinite(saved.maxContext) && saved.maxContext > 0) {
    config.maxContext = Math.floor(saved.maxContext);
  }
  // Hand-set capacity numbers are a decision, so they survive until detection
  // learns something better; nonsense falls back to "not learned".
  if (typeof saved.providerParallel === "number" && Number.isFinite(saved.providerParallel) && saved.providerParallel >= 0) {
    config.providerParallel = Math.min(64, Math.floor(saved.providerParallel));
  }
  if (typeof saved.providerParked === "number" && Number.isFinite(saved.providerParked) && saved.providerParked >= 0) {
    config.providerParked = Math.min(64, Math.floor(saved.providerParked));
  }
  if (
    typeof saved.providerBatchMethod === "string" &&
    ["", "declared", "timed", "declared+timed", "unknown"].includes(saved.providerBatchMethod)
  ) {
    config.providerBatchMethod = saved.providerBatchMethod;
  }
  if (saved.shell === "bash" || saved.shell === "pwsh") config.shell = saved.shell;
  if (typeof saved.systemPrompt === "string" && saved.systemPrompt.trim()) {
    config.systemPrompt =
      saved.systemPrompt === LEGACY_SYSTEM_PROMPT ||
      saved.systemPrompt === PRE_DSML_PROMPT ||
      saved.systemPrompt === PRE_SUGGESTIONS_PROMPT ||
      saved.systemPrompt === PRE_NEXT_STEPS_CONTRACT_PROMPT
        ? DEFAULT_SYSTEM_PROMPT
        : saved.systemPrompt;
  }
  if (typeof saved.reasoningInContext === "boolean") config.reasoningInContext = saved.reasoningInContext;
  if (typeof saved.showReasoning === "boolean") config.showReasoning = saved.showReasoning;
  if (typeof saved.chatShowReasoning === "boolean") config.chatShowReasoning = saved.chatShowReasoning;
  if (typeof saved.thinkingLevel === "string" && saved.thinkingLevel.trim()) {
    config.thinkingLevel = saved.thinkingLevel.trim().toLowerCase();
  }
  if (saved.shellMode === "auto" || saved.shellMode === "confirm") config.shellMode = saved.shellMode;
  if (typeof saved.allowOutsideWorkspace === "boolean") config.allowOutsideWorkspace = saved.allowOutsideWorkspace;
  if (typeof saved.maxSteps === "number" && saved.maxSteps >= 0) config.maxSteps = Math.floor(saved.maxSteps);
  if (typeof saved.maxToolCalls === "number" && saved.maxToolCalls >= 0) config.maxToolCalls = Math.floor(saved.maxToolCalls);
  if (typeof saved.maxRepeatedCalls === "number" && saved.maxRepeatedCalls > 0) {
    config.maxRepeatedCalls = Math.floor(saved.maxRepeatedCalls);
  }
  if (typeof saved.contextReserve === "number" && saved.contextReserve >= 0) {
    config.contextReserve = Math.floor(saved.contextReserve);
  }
  if (typeof saved.maxToolOutputChars === "number" && saved.maxToolOutputChars > 0) {
    config.maxToolOutputChars = Math.floor(saved.maxToolOutputChars);
  }
  if (typeof saved.temperature === "number" && saved.temperature >= 0 && saved.temperature <= 2) {
    config.temperature = saved.temperature;
  }
  if (typeof saved.topP === "number" && saved.topP >= 0 && saved.topP <= 1) {
    config.topP = saved.topP;
  }
  if (typeof saved.repeatPenalty === "number" && saved.repeatPenalty >= 0 && saved.repeatPenalty <= 2) {
    config.repeatPenalty = saved.repeatPenalty;
  }
  if (typeof saved.maxReasoningChars === "number" && saved.maxReasoningChars >= 0) {
    config.maxReasoningChars = Math.floor(saved.maxReasoningChars);
  }
  if (typeof saved.maxRetries === "number" && saved.maxRetries >= 0) {
    config.maxRetries = Math.floor(saved.maxRetries);
  }
  if (
    typeof saved.compactTriggerPercent === "number" &&
    saved.compactTriggerPercent > 0 &&
    saved.compactTriggerPercent <= 100
  ) {
    config.compactTriggerPercent = Math.floor(saved.compactTriggerPercent);
  }
  if (typeof saved.compactTriggerTokens === "number" && saved.compactTriggerTokens >= 0) {
    config.compactTriggerTokens = Math.floor(saved.compactTriggerTokens);
  }
  if (typeof saved.modelProfileId === "string") config.modelProfileId = saved.modelProfileId.trim();
  if (typeof saved.compactKeepTokens === "number" && saved.compactKeepTokens > 0) {
    config.compactKeepTokens = Math.floor(saved.compactKeepTokens);
  }
  if (typeof saved.compactInstructions === "string" && saved.compactInstructions.trim()) {
    config.compactInstructions = saved.compactInstructions;
  }
  if (typeof saved.compactShowSummary === "boolean") config.compactShowSummary = saved.compactShowSummary;
  if (typeof saved.debugEnabled === "boolean") config.debugEnabled = saved.debugEnabled;
  if (typeof saved.debugRawSys === "boolean") config.debugRawSys = saved.debugRawSys;
  if (Array.isArray(saved.debugChannels)) {
    config.debugChannels = saved.debugChannels.filter(
      (channel): channel is string =>
        typeof channel === "string" && channel.trim().length > 0,
    );
  }
  if (typeof saved.memoryEnabled === "boolean") config.memoryEnabled = saved.memoryEnabled;
  if (typeof saved.showMemoryOps === "boolean") config.showMemoryOps = saved.showMemoryOps;
  if (saved.memoryScope === "global" || saved.memoryScope === "local") config.memoryScope = saved.memoryScope;
  if (typeof saved.ambiguousWide === "boolean") config.ambiguousWide = saved.ambiguousWide;
  if (saved.diffMode === "merged" || saved.diffMode === "side-by-side") {
    config.diffMode = saved.diffMode;
  }
  if (Array.isArray(saved.mcpServers)) {
    config.mcpServers = (saved.mcpServers as unknown[])
      .map((raw) => {
        if (!raw || typeof raw !== "object") return null;
        const s = raw as Record<string, unknown>;
        const name = typeof s.name === "string" ? s.name.trim() : "";
        if (!name) return null;
        if (s.transport !== "stdio" && s.transport !== "http") return null;
        const entry: McpServerConfig = {
          name,
          transport: s.transport,
          enabled: s.enabled !== false,
        };
        if (typeof s.command === "string" && s.command.trim()) entry.command = s.command.trim();
        if (Array.isArray(s.args)) entry.args = s.args.map((a) => String(a));
        if (typeof s.url === "string" && s.url.trim()) entry.url = s.url.trim();
        if (s.headers && typeof s.headers === "object" && !Array.isArray(s.headers)) {
          entry.headers = Object.fromEntries(
            Object.entries(s.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
          );
        }
        return entry;
      })
      .filter((s): s is McpServerConfig => s !== null);
  }
  if (saved.mcpToolStates && typeof saved.mcpToolStates === "object" && !Array.isArray(saved.mcpToolStates)) {
    // Only real booleans survive: a typo in the settings file reads as "on",
    // the same way the built-in tool switches do.
    config.mcpToolStates = Object.fromEntries(
      Object.entries(saved.mcpToolStates as Record<string, unknown>).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  }
  if (typeof saved.userNick === "string") config.userNick = saved.userNick.trim();
  if (typeof saved.mouseCapture === "boolean") config.mouseCapture = saved.mouseCapture;
  if (typeof saved.extendedSessionView === "boolean") {
    config.extendedSessionView = saved.extendedSessionView;
  }
  if (typeof saved.memoryMaxChars === "number" && saved.memoryMaxChars >= 0) {
    config.memoryMaxChars = Math.floor(saved.memoryMaxChars);
  }
  if (
    saved.chatMemoryPolicy === "prompts" ||
    saved.chatMemoryPolicy === "both" ||
    saved.chatMemoryPolicy === "off"
  ) {
    config.chatMemoryPolicy = saved.chatMemoryPolicy;
  }
  if (typeof saved.wheelScrollLines === "number" && Number.isFinite(saved.wheelScrollLines)) {
    config.wheelScrollLines = Math.min(20, Math.max(1, Math.floor(saved.wheelScrollLines)));
  }
  if (typeof saved.imageVision === "boolean") config.imageVision = saved.imageVision;
  if (typeof saved.visionLowRes === "boolean") config.visionLowRes = saved.visionLowRes;
  if (typeof saved.visionOverviewPx === "number" && Number.isFinite(saved.visionOverviewPx)) {
    config.visionOverviewPx = Math.min(1536, Math.max(128, Math.floor(saved.visionOverviewPx)));
  }
  if (typeof saved.visionPrompt === "string") config.visionPrompt = saved.visionPrompt.trim();
  if (typeof saved.skillsEnabled === "boolean") config.skillsEnabled = saved.skillsEnabled;
  if (saved.skillStates && typeof saved.skillStates === "object") {
    for (const [name, state] of Object.entries(saved.skillStates)) {
      if (
        typeof name === "string" &&
        name.trim() &&
        (SKILL_STATES as readonly string[]).includes(String(state))
      ) {
        config.skillStates[name.trim()] = state as SkillState;
      }
    }
  }
  // Built-in tool switches and the settings target (config menu -> Tools and
  // Files tabs). Per name, so a project file can switch a tool either way
  // without restating the global file's whole list.
  if (saved.toolStates && typeof saved.toolStates === "object" && !Array.isArray(saved.toolStates)) {
    for (const [name, on] of Object.entries(saved.toolStates as Record<string, unknown>)) {
      if (typeof name === "string" && name.trim() && typeof on === "boolean") {
        config.toolStates[name.trim()] = on;
      }
    }
  }
  if (saved.pluginStates && typeof saved.pluginStates === "object" && !Array.isArray(saved.pluginStates)) {
    for (const [id, on] of Object.entries(saved.pluginStates as Record<string, unknown>)) {
      if (typeof id === "string" && id.trim() && typeof on === "boolean") {
        config.pluginStates[id.trim()] = on;
      }
    }
  }
  if (saved.settingsScope === "global" || saved.settingsScope === "local") {
    config.settingsScope = saved.settingsScope;
  }

  // Plugin descriptors are registered after the initial config load. Keep
  // unknown top-level keys now so disabling a plugin never deletes its saved
  // settings; activation applies the descriptor's default/env/validation.
  for (const [key, value] of Object.entries(saved)) {
    if (Object.prototype.hasOwnProperty.call(DEFAULTS, key)) continue;
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    (config as Record<string, unknown>)[key] = value;
  }
}

/**
 * Structural equality for configs, so the disk watch can tell "the file was
 * touched" from "a value actually moved" without two full JSON serializations.
 * Primitives compare strictly; arrays by length then element-wise; plain
 * objects by own enumerable key sets then value-wise. undefined and null are
 * distinct values, matching how loadConfig materializes absent optional keys.
 */
function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    if (a.length !== other.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!valuesEqual(a[i], other[i])) return false;
    }
    return true;
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  // JSON-compatible key semantics: an explicit undefined is the same absent
  // value as a missing key (JSON.stringify drops both), so the comparison
  // must not see a difference where serialization does not.
  const aKeys = Object.keys(ao).filter((key) => ao[key] !== undefined);
  const bKeys = Object.keys(bo).filter((key) => bo[key] !== undefined);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(bo, key)) return false;
    if (!valuesEqual(ao[key], bo[key])) return false;
  }
  return true;
}

export function configEquals(a: Config, b: Config): boolean {
  return valuesEqual(a, b);
}

export function loadConfig(cwd: string = process.cwd()): Config {
  const config: Config = { ...DEFAULTS };
  // Shallow spread shares the map references with DEFAULTS: copy them so one
  // loaded config never mutates the next.
  config.skillStates = { ...DEFAULTS.skillStates };
  config.toolStates = { ...DEFAULTS.toolStates };
  config.pluginStates = { ...DEFAULTS.pluginStates };
  config.providerProfiles = normalizeProviderProfiles(DEFAULTS.providerProfiles);
  config.activeProviderProfile = DEFAULTS.activeProviderProfile;
  config.activeProviderServer = DEFAULTS.activeProviderServer;

  // Two settings layers. The global file (`~/.cucode/config.json`) carries the
  // machine-wide setup; this folder's `.cucode/config.json`, when present,
  // overrides the keys it holds. Which file a save writes is the saved
  // `settingsScope`, resolved by settingsFileFor.
  applyConfigFile(config, CONFIG_FILE);
  const projectFile = projectConfigFile(cwd);
  if (projectFile !== CONFIG_FILE) applyConfigFile(config, projectFile);

  // Environment variables win over the saved files.
  if (process.env.CUCODE_PROVIDER_URL) config.providerUrl = process.env.CUCODE_PROVIDER_URL;
  if (process.env.CUCODE_API_KEY !== undefined) config.apiKey = process.env.CUCODE_API_KEY;
  if (process.env.CUCODE_MODEL) config.model = process.env.CUCODE_MODEL;
  if (process.env.CUCODE_PROVIDER_URL || process.env.CUCODE_API_KEY !== undefined || process.env.CUCODE_MODEL) {
    clearProviderSelection(config);
  }
  if (process.env.CUCODE_MAX_CONTEXT) {
    const n = Number(process.env.CUCODE_MAX_CONTEXT);
    if (Number.isFinite(n) && n > 0) config.maxContext = Math.floor(n);
  }
  if (process.env.CUCODE_SHELL === "bash" || process.env.CUCODE_SHELL === "pwsh") {
    config.shell = process.env.CUCODE_SHELL;
  }
  if (process.env.CUCODE_REASONING_IN_CONTEXT !== undefined) {
    config.reasoningInContext = envBool("CUCODE_REASONING_IN_CONTEXT", config.reasoningInContext);
  }
  if (process.env.CUCODE_SHOW_REASONING !== undefined) {
    config.showReasoning = envBool("CUCODE_SHOW_REASONING", config.showReasoning);
  }
  if (process.env.CUCODE_CHAT_SHOW_REASONING !== undefined) {
    config.chatShowReasoning = envBool("CUCODE_CHAT_SHOW_REASONING", config.chatShowReasoning);
  }
  if (process.env.CUCODE_THINKING_LEVEL !== undefined) {
    config.thinkingLevel = process.env.CUCODE_THINKING_LEVEL.trim().toLowerCase();
  }
  if (process.env.CUCODE_SHELL_MODE === "auto" || process.env.CUCODE_SHELL_MODE === "confirm") {
    config.shellMode = process.env.CUCODE_SHELL_MODE;
  }
  if (process.env.CUCODE_ALLOW_OUTSIDE_WORKSPACE !== undefined) {
    config.allowOutsideWorkspace = envBool("CUCODE_ALLOW_OUTSIDE_WORKSPACE", config.allowOutsideWorkspace);
  }
  config.maxSteps = envLimit("CUCODE_MAX_STEPS", config.maxSteps);
  config.maxToolCalls = envLimit("CUCODE_MAX_TOOL_CALLS", config.maxToolCalls);
  config.maxRepeatedCalls = envNumber("CUCODE_MAX_REPEATED_CALLS", config.maxRepeatedCalls);
  config.contextReserve = envNumber("CUCODE_CONTEXT_RESERVE", config.contextReserve);
  config.maxToolOutputChars = envNumber("CUCODE_MAX_TOOL_OUTPUT_CHARS", config.maxToolOutputChars);
  config.maxRetries = envNumber("CUCODE_MAX_RETRIES", config.maxRetries);
  config.maxReasoningChars = envLimit("CUCODE_MAX_REASONING_CHARS", config.maxReasoningChars);
  if (process.env.CUCODE_TEMPERATURE !== undefined) {
    const t = Number(process.env.CUCODE_TEMPERATURE);
    if (Number.isFinite(t) && t >= 0 && t <= 2) config.temperature = t;
  }
  if (process.env.CUCODE_TOP_P !== undefined) {
    const p = Number(process.env.CUCODE_TOP_P);
    if (Number.isFinite(p) && p >= 0 && p <= 1) config.topP = p;
  }
  if (process.env.CUCODE_REPEAT_PENALTY !== undefined) {
    const penalty = Number(process.env.CUCODE_REPEAT_PENALTY);
    if (Number.isFinite(penalty) && penalty >= 0 && penalty <= 2) config.repeatPenalty = penalty;
  }
  if (process.env.CUCODE_TOP_K !== undefined) {
    const k = Number(process.env.CUCODE_TOP_K);
    if (Number.isFinite(k) && k >= 0 && k <= 1000) config.topK = Math.floor(k);
  }
  if (process.env.CUCODE_MIN_P !== undefined) {
    const p = Number(process.env.CUCODE_MIN_P);
    if (Number.isFinite(p) && p >= 0 && p <= 1) config.minP = p;
  }
  config.compactTriggerPercent = Math.min(
    100,
    envNumber("CUCODE_COMPACT_TRIGGER_PERCENT", config.compactTriggerPercent),
  );
  config.compactTriggerTokens = envLimit("CUCODE_COMPACT_TRIGGER_TOKENS", config.compactTriggerTokens);
  config.compactKeepTokens = envNumber("CUCODE_COMPACT_KEEP_TOKENS", config.compactKeepTokens);
  if (process.env.CUCODE_COMPACT_INSTRUCTIONS) {
    config.compactInstructions = process.env.CUCODE_COMPACT_INSTRUCTIONS;
  }
  if (process.env.CUCODE_COMPACT_SHOW_SUMMARY !== undefined) {
    config.compactShowSummary = envBool(
      "CUCODE_COMPACT_SHOW_SUMMARY",
      config.compactShowSummary,
    );
  }
  if (process.env.CUCODE_DEBUG !== undefined) {
    config.debugEnabled = envBool("CUCODE_DEBUG", config.debugEnabled);
  }
  if (process.env.CUCODE_DEBUG_CHANNELS) {
    config.debugChannels = process.env.CUCODE_DEBUG_CHANNELS
      .split(",")
      .map((channel) => channel.trim())
      .filter((channel) => channel.length > 0);
  }
  if (process.env.CUCODE_DEBUG_RAW_SYS !== undefined) {
    config.debugRawSys = envBool("CUCODE_DEBUG_RAW_SYS", config.debugRawSys);
  }
  if (process.env.CUCODE_MEMORY !== undefined) {
    config.memoryEnabled = envBool("CUCODE_MEMORY", config.memoryEnabled);
  }
  if (process.env.CUCODE_SHOW_MEMORY_OPS !== undefined) {
    config.showMemoryOps = envBool("CUCODE_SHOW_MEMORY_OPS", config.showMemoryOps);
  }
  if (process.env.CUCODE_MEMORY_SCOPE !== undefined) {
    const scope = process.env.CUCODE_MEMORY_SCOPE.trim().toLowerCase();
    if (scope === "global" || scope === "local") config.memoryScope = scope;
  }
  if (process.env.CUCODE_AMBIGUOUS_WIDE !== undefined) {
    config.ambiguousWide = envBool("CUCODE_AMBIGUOUS_WIDE", config.ambiguousWide);
    config.mouseCapture = envBool("CUCODE_MOUSE", config.mouseCapture);
  }
  if (process.env.CUCODE_EXTENDED_SESSION_VIEW !== undefined) {
    config.extendedSessionView = envBool(
      "CUCODE_EXTENDED_SESSION_VIEW",
      config.extendedSessionView,
    );
  }
  if (process.env.CUCODE_DIFF_MODE === "merged" || process.env.CUCODE_DIFF_MODE === "side-by-side") {
    config.diffMode = process.env.CUCODE_DIFF_MODE;
  }
  if (process.env.CUCODE_MEMORY_MAX_CHARS !== undefined) {
    const n = Number(process.env.CUCODE_MEMORY_MAX_CHARS);
    if (Number.isFinite(n) && n >= 0) config.memoryMaxChars = Math.floor(n);
  }
  if (process.env.CUCODE_CHAT_MEMORY_POLICY !== undefined) {
    const policy = process.env.CUCODE_CHAT_MEMORY_POLICY.trim().toLowerCase();
    if (policy === "prompts" || policy === "both" || policy === "off") config.chatMemoryPolicy = policy;
  }
  if (process.env.CUCODE_WHEEL_SCROLL_LINES !== undefined) {
    const n = Number(process.env.CUCODE_WHEEL_SCROLL_LINES);
    if (Number.isFinite(n) && n >= 1) {
      config.wheelScrollLines = Math.min(20, Math.floor(n));
    }
  }
  if (process.env.CUCODE_IMAGE_VISION !== undefined) {
    config.imageVision = envBool("CUCODE_IMAGE_VISION", config.imageVision);
  }
  if (process.env.CUCODE_VISION_LOWRES !== undefined) {
    config.visionLowRes = envBool("CUCODE_VISION_LOWRES", config.visionLowRes);
  }
  if (process.env.CUCODE_VISION_OVERVIEW_PX !== undefined) {
    const n = Number(process.env.CUCODE_VISION_OVERVIEW_PX);
    if (Number.isFinite(n) && n > 0) {
      config.visionOverviewPx = Math.min(1536, Math.max(128, Math.floor(n)));
    }
  }
  if (process.env.CUCODE_VISION_PROMPT !== undefined) {
    config.visionPrompt = process.env.CUCODE_VISION_PROMPT.trim();
  }
  if (process.env.CUCODE_SKILLS !== undefined) {
    config.skillsEnabled = envBool("CUCODE_SKILLS", config.skillsEnabled);
  }
  if (process.env.CUCODE_PROJECT_DOCS !== undefined) {
    config.projectDocsEnabled = envBool("CUCODE_PROJECT_DOCS", config.projectDocsEnabled);
  }
  // CUCODE_DISABLE_TOOLS="grep,shell" switches built-ins off for one run
  // without touching either settings file; CUCODE_SETTINGS_SCOPE picks the
  // write target (global | local).
  if (process.env.CUCODE_DISABLE_TOOLS) {
    for (const name of process.env.CUCODE_DISABLE_TOOLS.split(",")) {
      const tool = name.trim();
      if (tool) config.toolStates[tool] = false;
    }
  }
  if (process.env.CUCODE_SETTINGS_SCOPE === "global" || process.env.CUCODE_SETTINGS_SCOPE === "local") {
    config.settingsScope = process.env.CUCODE_SETTINGS_SCOPE;
  }

  // Descriptors registered by an earlier plugin load also apply when a config
  // reload creates a fresh object.
  applyPluginConfigSchemas(config as Record<string, unknown>);
  reconcileProviderSelection(config);
  return config;
}

export function saveConfig(config: Config, cwd: string = process.cwd()): string {
  const file = settingsFileFor(config, cwd);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(config, null, 2) + "\n", { encoding: "utf8" });
  return file;
}


// ---------------------------------------------------------------------------
// Startup config-file gate: cucode refuses to run until config.json parses.
// The report is built for a human at a terminal: the exact file, the exact
// line when the cause is one of the classics (comments, single or curly
// quotes, trailing commas, an unclosed string), and a way out that cannot
// lose data. All of it runs before any connection, terminal setup, or LLM.
// ---------------------------------------------------------------------------

interface JsonHint {
  line: number;
  hint: string;
}

/**
 * Best-effort look at WHY a text failed to parse as JSON: scans the raw
 * text for the mistakes people actually make by hand in config files.
 * The engine itself reports no position on this runtime, so this scan is
 * what turns "JSON Parse error" into "around line 7: ...".
 */
export function diagnoseJsonText(text: string): JsonHint[] {
  const hints: JsonHint[] = [];
  if (text.charCodeAt(0) === 0xfeff) {
    hints.push({
      line: 1,
      hint: "the file starts with an invisible byte-order mark - save it as plain UTF-8",
    });
  }
  let line = 1;
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\n") {
      // A raw line break cannot sit inside a JSON string: whatever opened
      // the quote forgot to close it.
      if (inString) {
        hints.push({ line, hint: 'a text string starting on this line is never closed (missing a trailing ")' });
        inString = false;
      }
      line += 1;
      continue;
    }
    if (inString) {
      if (ch === "\\") i += 1;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "/" && text[i + 1] === "/") {
      hints.push({ line, hint: "comments are not allowed in JSON" });
      const eol = text.indexOf("\n", i);
      if (eol < 0) break;
      i = eol - 1; // the loop will count the newline
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      hints.push({ line, hint: "comments are not allowed in JSON" });
      let j = i + 2;
      while (j < text.length && !(text[j] === "*" && text[j + 1] === "/")) {
        if (text[j] === "\n") line += 1;
        j += 1;
      }
      i = j + 1;
      continue;
    }
    if (ch === "'") {
      hints.push({ line, hint: 'strings and keys must use double quotes (") - a single quote starts here' });
      const eol = text.indexOf("\n", i);
      const closing = text.indexOf("'", i + 1);
      if (closing > 0 && (eol < 0 || closing < eol)) i = closing;
      continue;
    }
    if ("\u201c\u201d\u2018\u2019".includes(ch)) {
      hints.push({ line, hint: 'a curly quote from a text editor sits here - JSON needs the straight (") kind' });
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j])) j += 1;
      if (text[j] === "}" || text[j] === "]") {
        hints.push({ line, hint: `trailing comma: remove the , just before the ${text[j]}` });
      }
    }
  }
  if (inString) {
    hints.push({
      line,
      hint: 'a text string remains unclosed at the end of the file (missing a trailing ")',
    });
  }
  return hints;
}

/**
 * Why is this text not a usable config file? Returns zero or more problem
 * descriptions (already human wording, no path - the caller adds context);
 * [] when the text would load. Pure: no filesystem, no network.
 */
export function validateConfigText(text: string): string[] {
  if (!text.trim()) return ["the file is empty - it holds nothing to load"];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const engine = String((error as Error).message || error).replace(
      /^JSON Parse error:\s*/i,
      "the parser stopped at: ",
    );
    const seen = new Set<string>();
    const bullets: string[] = [];
    for (const h of diagnoseJsonText(text)) {
      const key = h.line + "|" + h.hint;
      if (seen.has(key)) continue;
      seen.add(key);
      bullets.push(`around line ${h.line}: ${h.hint}`);
      if (bullets.length >= 5) break;
    }
    if (!bullets.length) return [engine];
    return [`the text is not valid JSON - ${engine}`, ...bullets];
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return [
      'the file is valid JSON, but a config file must be a single object - it should start with "{" and end with "}"',
    ];
  }
  return [];
}

export interface ConfigFileProblem {
  /** One-line cause, fit for the chat line (no path, no newlines). */
  headline: string;
  /** Full plain-text report, already joined with newlines, no trailing one. */
  report: string;
}

/**
 * One settings layer's startup problem: same words for the global file and the
 * project file, with the layer named so a stopped startup points at the exact
 * file to open. Null when the file is absent or sound.
 */
function configLayerProblem(file: string, layer: string, fallback: string): ConfigFileProblem | null {
  if (!existsSync(file)) return null;
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    const cause = String((error as Error).message || error);
    return {
      headline: `the ${layer} file exists but cannot be read: ${cause}`,
      report: [
        `cucode stopped at startup: its ${layer} config file exists but cannot be read.`,
        "",
        `  file:    ${file}`,
        `  problem: ${cause}`,
        "",
        "  how to fix:",
        "    1. check the file is a normal file you can open (permissions,",
        "       not a folder, not locked by another program).",
        `    2. if it is damaged beyond repair, rename it to ${"\u0060"}config.json.bak${"\u0060"} or delete`,
        `       it - cucode ${fallback} and recreates it on save.`,
        "",
        "nothing was started and nothing else was changed.",
      ].join("\n"),
    };
  }
  const problems = validateConfigText(text);
  if (!problems.length) return null;
  return {
    headline: problems[0],
    report: [
      `cucode stopped at startup: its ${layer} config file cannot be understood.`,
      "",
      `  file:    ${file}`,
      "  problem:",
      ...problems.map((p) => `    - ${p}`),
      "",
      "  how to fix:",
      "    1. open the file in a plain text editor and repair the line above.",
      '       JSON wants double quotes on every key and value, no comments,',
      "       and no comma after the last entry.",
      "    2. not sure what changed? rename the file (e.g. to config.json.bak)",
      `       or delete it - cucode ${fallback}. your`,
      "       sessions, memory, and history live in other files and stay put.",
      "",
      "nothing was started and nothing else was changed - fix or remove the",
      "file, then run cucode again.",
    ].join("\n"),
  };
}

/**
 * The startup check: read both settings layers - the global file, then this
 * folder's own `.cucode/config.json` - and describe every problem in user
 * words, first broken file wins. Null when there is nothing to complain about,
 * including when neither file exists at all (a first run just uses defaults).
 */
export function configFileProblem(cwd: string = process.cwd()): ConfigFileProblem | null {
  const projectFile = projectConfigFile(cwd);
  const layers: [string, string, string][] = [
    [CONFIG_FILE, "global", "starts with defaults"],
  ];
  // The settings home IS this folder (CUCODE_HOME unset, cwd = home): one
  // file, one check.
  if (projectFile !== CONFIG_FILE) {
    layers.push([projectFile, "project", "falls back to your global settings"]);
  }
  for (const [file, layer, fallback] of layers) {
    const problem = configLayerProblem(file, layer, fallback);
    if (problem) return problem;
  }
  return null;
}

// The live app config, owned here: ESM import bindings are read-only
// outside their module, so every swap goes through setConfig and every
export let config: Config = loadConfig();
export function setConfig(next: Config): void {
  applyPluginConfigSchemas(next as Record<string, unknown>);
  config = next;
}