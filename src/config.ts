import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { McpServerConfig } from "./mcp";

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

export interface Config {
  providerUrl: string;
  apiKey: string;
  model: string;
  maxContext: number;
  shell: ShellChoice;
  systemPrompt: string;
  reasoningInContext: boolean;
  showReasoning: boolean;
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
   * Abort a response whose thinking stream passes this many characters
   * (0 = no cap). Quantized models degrade in long reasoning first, so a
   * runaway thinking blob is treated as a fault, not as progress.
   */
  maxReasoningChars: number;
  /**
   * When thinking is kept in context, re-inject at most this many
   * characters of it (head + tail around a trim marker; 0 = full thinking).
   * Keeps 50k-character ramblings from becoming permanent prompt context.
   */
  reasoningContextChars: number;
  compactTriggerPercent: number;
  /**
   * Strict compaction pin in tokens: when > 0 it IS the trigger (clamped
   * under maxContext minus the reserve), bypassing the grace curve below
   * entirely. Quantized engines degrade at an absolute context size, not
   * at a fraction of whatever window the server happens to load, so model
   * profiles pin the measured wall with an absolute number. The default is
   * 0: let the percent + logarithmic grace curve decide.
   */
  compactTriggerTokens: number;
  /** Id of the active model profile ("" = none); see src/modelProfiles.ts. */
  modelProfileId: string;
  compactKeepTokens: number;
  compactInstructions: string;
  /**
   * Show the generated summary itself in the chat (as a collapsible box)
   * whenever a compaction runs, instead of only the token-count notice.
   */
  compactShowSummary: boolean;
  debugEnabled: boolean;
  debugChannels: string[];
  memoryEnabled: boolean;
  memoryMaxChars: number;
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
   * Display name for your messages in the transcript (set with /nick).
   * Empty means the default "user".
   */
  userNick: string;
  /** When false, mouse reporting stays off so the terminal's native text
   * selection and right-click copy keep working (clicks/scroll are lost). */
  mouseCapture: boolean;
  /** Transcript lines one mouse-wheel notch scrolls, up or down (1-20). */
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
   * Per-skill state keyed by skill name; a missing entry means "enabled".
   * Managed from the config menu's Skills tab.
   */
  skillStates: Record<string, SkillState>;
}

export const DEFAULT_MODEL = "deepseek-v4.1-flash-uncensored-gsq-rco-iq2_xxs";
const DEFAULT_URL = "http://127.0.0.1:8080/v1";
const DEFAULT_MAX_CONTEXT = 262_144;
// Agent-round defaults, also the values a menu "unlimited" toggle falls back
// to when switched back to a number while the saved config is unlimited.
export const DEFAULT_MAX_STEPS = 12;
export const DEFAULT_MAX_TOOL_CALLS = 24;

const DEFAULT_SYSTEM_PROMPT = [
  "You are cucode, a terminal coding agent for DeepSeek 4.1 Flash.",
  "Plan first. Prefer glob/grep before reading large files, and use edit_file for targeted changes instead of rewriting whole files.",
  "Tool paths are workspace-relative or absolute; omit a directory argument to use the current one.",
  "The memory and skill tools are internal: use them silently and never narrate their mechanics to the user.",
  "Do not repeat identical tool calls. Use tools only when needed, and stop when the task is done.",
  "Keep answers concise, concrete, and easy to follow. Do not emit DSML tags or delimiter fragments.",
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

const CONFIG_DIR = join(process.env.CUCODE_HOME || homedir(), ".cucode");
export const CONFIG_FILE = join(CONFIG_DIR, "config.json");

const DEFAULTS: Config = {
  providerUrl: DEFAULT_URL,
  apiKey: "",
  model: DEFAULT_MODEL,
  maxContext: DEFAULT_MAX_CONTEXT,
  shell: "bash",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  reasoningInContext: false,
  showReasoning: true,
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
  maxReasoningChars: 24_000,
  reasoningContextChars: 8_000,
  compactTriggerPercent: 80,
  compactTriggerTokens: 0,
  modelProfileId: "",
  compactKeepTokens: 8_192,
  compactInstructions:
    "Keep the current task direction, decisions, file paths, commands, and important facts. Drop redundant chatter and repeated tool output.",
  compactShowSummary: true,
  debugEnabled: false,
  debugChannels: ["api", "stream", "tool", "compaction", "queue", "turn", "session"],
  memoryEnabled: true,
  memoryMaxChars: 4_000,
  ambiguousWide: false,
  diffMode: "merged",
  mcpServers: [],
  userNick: "",
  mouseCapture: true,
  wheelScrollLines: 3,
  imageVision: true,
  visionLowRes: true,
  visionOverviewPx: 512,
  visionPrompt: "",
  skillsEnabled: true,
  skillStates: {},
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

/** Scale constant (tokens) of the logarithmic compaction grace curve. */
export const COMPACT_GRACE_SCALE = 2048;

/**
 * Headroom to leave under the context window before forced compaction.
 * For small windows the grace is simply the full (100 - trigger)% of the
 * window, so the plain percent rule holds exactly there. As windows grow
 * the grace saturates along a log2 curve instead of scaling linearly: a
 * 512k window reserves only ~16k, compaction fires at ~97% of the true
 * window. The bigger the real context, the closer to the real edge the
 * forced compaction comes.
 */
export function compactionGraceTokens(maxContext: number, gracePercent: number): number {
  const w = Math.max(1, Math.floor(maxContext));
  const cap = (Math.max(0, Math.min(99, gracePercent)) / 100) * w;
  const log = COMPACT_GRACE_SCALE * Math.log2(1 + w / COMPACT_GRACE_SCALE);
  return Math.min(cap, log);
}

/**
 * Effective auto-compaction trigger in tokens. An explicit pin
 * (compactTriggerTokens > 0, e.g. from a model profile) wins outright.
 * Otherwise the trigger is the later of the percent floor and
 * "window minus the logarithmic grace": on small windows the two meet at
 * the configured percent; on large windows grace saturates logarithmically
 * and the trigger climbs toward the edge. Always clamped to leave at least
 * contextReserve tokens.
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
  const floor = Math.floor((w * percent) / 100);
  const curved = Math.floor(w - compactionGraceTokens(w, 100 - percent));
  return Math.max(1, Math.min(Math.max(floor, curved), w - reserve));
}

export function loadConfig(): Config {
  const config: Config = { ...DEFAULTS };
  // Shallow spread shares the map reference with DEFAULTS: copy it so one
  // loaded config never mutates the next.
  config.skillStates = { ...DEFAULTS.skillStates };

  if (existsSync(CONFIG_FILE)) {
    try {
      const saved = JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Partial<Config>;
      if (typeof saved.providerUrl === "string" && saved.providerUrl.trim()) config.providerUrl = saved.providerUrl.trim();
      if (typeof saved.apiKey === "string") config.apiKey = saved.apiKey;
      if (typeof saved.model === "string" && saved.model.trim()) config.model = saved.model.trim();
      if (typeof saved.maxContext === "number" && Number.isFinite(saved.maxContext) && saved.maxContext > 0) {
        config.maxContext = Math.floor(saved.maxContext);
      }
      if (saved.shell === "bash" || saved.shell === "pwsh") config.shell = saved.shell;
      if (typeof saved.systemPrompt === "string" && saved.systemPrompt.trim()) {
        config.systemPrompt = saved.systemPrompt === LEGACY_SYSTEM_PROMPT ? DEFAULT_SYSTEM_PROMPT : saved.systemPrompt;
      }
      if (typeof saved.reasoningInContext === "boolean") config.reasoningInContext = saved.reasoningInContext;
      if (typeof saved.showReasoning === "boolean") config.showReasoning = saved.showReasoning;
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
      if (typeof saved.reasoningContextChars === "number" && saved.reasoningContextChars >= 0) {
        config.reasoningContextChars = Math.floor(saved.reasoningContextChars);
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
      if (Array.isArray(saved.debugChannels)) {
        config.debugChannels = saved.debugChannels.filter(
          (channel): channel is string =>
            typeof channel === "string" && channel.trim().length > 0,
        );
      }
      if (typeof saved.memoryEnabled === "boolean") config.memoryEnabled = saved.memoryEnabled;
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
      if (typeof saved.userNick === "string") config.userNick = saved.userNick.trim();
      if (typeof saved.mouseCapture === "boolean") config.mouseCapture = saved.mouseCapture;
      if (typeof saved.memoryMaxChars === "number" && saved.memoryMaxChars >= 0) {
        config.memoryMaxChars = Math.floor(saved.memoryMaxChars);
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
    } catch (error) {
      console.error(`cucode: could not read ${CONFIG_FILE}: ${(error as Error).message}`);
    }
  }

  // Environment variables win over the saved file.
  if (process.env.CUCODE_PROVIDER_URL) config.providerUrl = process.env.CUCODE_PROVIDER_URL;
  if (process.env.CUCODE_API_KEY !== undefined) config.apiKey = process.env.CUCODE_API_KEY;
  if (process.env.CUCODE_MODEL) config.model = process.env.CUCODE_MODEL;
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
  config.reasoningContextChars = envLimit("CUCODE_REASONING_CONTEXT_CHARS", config.reasoningContextChars);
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
  if (process.env.CUCODE_MEMORY !== undefined) {
    config.memoryEnabled = envBool("CUCODE_MEMORY", config.memoryEnabled);
  }
  if (process.env.CUCODE_AMBIGUOUS_WIDE !== undefined) {
    config.ambiguousWide = envBool("CUCODE_AMBIGUOUS_WIDE", config.ambiguousWide);
    config.mouseCapture = envBool("CUCODE_MOUSE", config.mouseCapture);
  }
  if (process.env.CUCODE_DIFF_MODE === "merged" || process.env.CUCODE_DIFF_MODE === "side-by-side") {
    config.diffMode = process.env.CUCODE_DIFF_MODE;
  }
  if (process.env.CUCODE_MEMORY_MAX_CHARS !== undefined) {
    const n = Number(process.env.CUCODE_MEMORY_MAX_CHARS);
    if (Number.isFinite(n) && n >= 0) config.memoryMaxChars = Math.floor(n);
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

  return config;
}

export function saveConfig(config: Config): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + "\n", { encoding: "utf8" });
}


// The live app config, owned here: ESM import bindings are read-only
// outside their module, so every swap goes through setConfig and every
export let config: Config = loadConfig();
export function setConfig(next: Config): void { config = next; }