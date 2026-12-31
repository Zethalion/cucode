import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config } from "./config";

/**
 * Model profiles: named bundles of knobs and system-prompt guidance that a
 * model family needs to work well on local engines, distilled from measured
 * debug.log evidence rather than guesses. A profile applies when a matching
 * model id is adopted, at startup while no profile decision has been
 * recorded (reconcileProfile), or via /profile; it never rewrites values
 * behind the user's back afterwards - later knob edits belong to the user.
 *
 * Profiles are DATA, not code: every one lives in a `.json` file of its own,
 * so adding a model needs no TypeScript edit. Three roots are scanned, each
 * overriding the previous by id:
 *
 *   <repo>/profiles/<id>.json                    shipped defaults
 *   ~/.cucode/profiles/<id>.json                 this machine ($CUCODE_HOME aware)
 *   <cwd>/.cucode/profiles/<id>.json             this workspace
 *
 * A malformed file never breaks a start: it is skipped and reported through
 * profileProblems(), and /profile lists what did load.
 */
export type ProfileKnob =
  | "maxReasoningChars"
  | "temperature"
  | "topP"
  | "topK"
  | "minP"
  | "repeatPenalty"
  | "compactTriggerPercent"
  | "compactTriggerTokens"
  | "compactKeepTokens"
  | "reasoningInContext"
  | "maxContext"
  | "contextReserve"
  | "maxSteps"
  | "maxToolCalls"
  | "maxToolOutputChars";

/** Each knob's value type, so a file that puts "0" where 0 belongs is a
 *  reported problem instead of a string riding into the request body. */
const KNOWN_KNOBS: Record<string, "number" | "boolean"> = {
  maxReasoningChars: "number",
  temperature: "number",
  topP: "number",
  topK: "number",
  minP: "number",
  repeatPenalty: "number",
  compactTriggerPercent: "number",
  compactTriggerTokens: "number",
  compactKeepTokens: "number",
  reasoningInContext: "boolean",
  maxContext: "number",
  contextReserve: "number",
  maxSteps: "number",
  maxToolCalls: "number",
  maxToolOutputChars: "number",
};

const DSML_DIALECTS = ["1017", "1214"] as const;
const TOOL_PARSERS = ["mistral5"] as const;
const REASONING_FIELDS = ["reasoning_content", "reasoning", "thinking"] as const;

export interface ModelProfile {
  id: string;
  label: string;
  /** Case-insensitive substrings matched against model ids. */
  patterns: string[];
  /** Knobs written when the profile applies (each value evidence-backed). */
  set: Partial<Pick<Config, ProfileKnob>>;
  /** Optional guidance appended to the system prompt; logic-only profiles use an empty string. */
  addendum: string;
  /**
   * Whether the served engine lets DeepSeek-style DSML tool-call markup leak
   * into content/reasoning text (false when the chat template translates
   * tool calls natively into provider tool_calls). Absent = false: wire
   * scraping is OPT-IN per profile - the DSML dialect is a DeepSeek-family
   * failure mode, and scraping a native engine's own tool-call spellings
   * risks eating real output (measured: swallowed whole stream tails).
   * Gates src/dsml.ts only.
   */
  dsml?: boolean;
  /**
   * DSML/channel dialect for the checkpoint: "1017" is the original
   * DSML-bar invoke dialect; "1214" adds plain <DSML>/<invoke>/to=functions.*
   * spellings and [analysis]/<think> channel markers. Defaults to "1017"
   * when dsml is true.
   */
  dsmlDialect?: "1017" | "1214";
  /**
   * Text-channel tool-call dialect for engines whose serve writes calls
   * into prose instead of provider tool_calls. "mistral5" is the
   * [TOOL_CALLS]name[ARGS]{json} spelling the Mistral 5 family (NemoChonk)
   * leaks on the Strata serve; it is parsed by src/mistral.ts, never by the
   * DS4-only DSML machinery. Absent = no text-channel scraping.
   */
  toolParser?: "mistral5";
  /**
   * The message field this provider family uses for the thinking channel,
   * in both directions: served on streamed deltas and accepted on replay.
   * llama.cpp and Strata spell it `reasoning_content`, OpenRouter-style
   * relays `reasoning`, a few others `thinking`. Absent = auto-detect from
   * what the provider actually serves (remembered per config) and default
   * to `reasoning_content`. Internally the channel is always
   * ChatMessage.reasoning_content; this knob only names the wire dialect.
   */
  reasoningField?: "reasoning_content" | "reasoning" | "thinking";
  /**
   * What each thinking level this model serves actually does, keyed by the
   * level name as the engine reports it. The browser popup (Tab on
   * `/thinking`, or the status-row picker) reads this to explain the
   * highlighted row; levels with no entry show only their name.
   */
  thinkingLevels?: Record<string, string>;
  /**
   * The level names that are model-family extensions rather than the
   * provider's native effort ladder (auto/none/low/medium/high/xhigh/max).
   * The picker tags these rows "extended" so a mods serve's persona list
   * reads as what it is: extra modes the chat template bolted on.
   */
  extendedThinkingLevels?: string[];
  /**
   * Provenance: what was measured, when, and why a knob sits where it does.
   * Read by people (`/profile`, the JSON file) and never sent to a provider.
   */
  notes?: string[];
  /** Absolute path the profile was loaded from; set by the loader. */
  source?: string;
}

/** A profile file that could not be used, with the reason a human can fix. */
export interface ProfileLoadProblem {
  file: string;
  message: string;
}

/** The three scan roots, in precedence order (later overrides earlier by id). */
export function profileRoots(cwd: string = process.cwd()): string[] {
  const here = dirname(fileURLToPath(import.meta.url));
  return [
    join(here, "..", "profiles"),
    join(process.env.CUCODE_HOME || homedir(), ".cucode", "profiles"),
    join(cwd, ".cucode", "profiles"),
  ];
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Read one profile file; null with a recorded problem when it is unusable. */
function parseProfile(file: string, text: string): { profile: ModelProfile | null; problem: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { profile: null, problem: `not valid JSON: ${(error as Error).message}` };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { profile: null, problem: "expected a JSON object" };
  }
  const doc = raw as Record<string, unknown>;
  const id = str(doc.id).toLowerCase();
  if (!id) return { profile: null, problem: 'missing or empty "id"' };
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(id)) {
    return { profile: null, problem: `id "${id}" takes only letters, digits, dot, dash, underscore` };
  }
  const label = str(doc.label);
  if (!label) return { profile: null, problem: 'missing or empty "label"' };
  const patterns = Array.isArray(doc.patterns) ? doc.patterns.map(str).filter(Boolean) : [];
  if (!patterns.length) return { profile: null, problem: '"patterns" needs at least one model-id substring' };

  const problems: string[] = [];
  const set: Record<string, number | boolean> = {};
  if (doc.set !== undefined) {
    if (!doc.set || typeof doc.set !== "object" || Array.isArray(doc.set)) {
      problems.push('"set" must be an object of knob names to values');
    } else {
      for (const [key, value] of Object.entries(doc.set as Record<string, unknown>)) {
        const kind = KNOWN_KNOBS[key];
        if (!kind) {
          problems.push(`unknown knob "${key}"`);
          continue;
        }
        if (typeof value !== kind || (kind === "number" && !Number.isFinite(value as number))) {
          problems.push(`"${key}" must be a ${kind}`);
          continue;
        }
        set[key] = value as number | boolean;
      }
    }
  }
  const profile: ModelProfile = { id, label, patterns, set, addendum: typeof doc.addendum === "string" ? doc.addendum : "" };
  if (doc.dsml !== undefined) {
    if (typeof doc.dsml !== "boolean") problems.push('"dsml" must be true or false');
    else profile.dsml = doc.dsml;
  }
  if (doc.dsmlDialect !== undefined) {
    const v = str(doc.dsmlDialect);
    if (!(DSML_DIALECTS as readonly string[]).includes(v)) problems.push(`"dsmlDialect" takes ${DSML_DIALECTS.join(" / ")}`);
    else profile.dsmlDialect = v as ModelProfile["dsmlDialect"];
  }
  if (doc.toolParser !== undefined) {
    const v = str(doc.toolParser);
    if (!(TOOL_PARSERS as readonly string[]).includes(v)) problems.push(`"toolParser" takes ${TOOL_PARSERS.join(" / ")}`);
    else profile.toolParser = v as ModelProfile["toolParser"];
  }
  if (doc.reasoningField !== undefined) {
    const v = str(doc.reasoningField);
    if (!(REASONING_FIELDS as readonly string[]).includes(v)) problems.push(`"reasoningField" takes ${REASONING_FIELDS.join(" / ")}`);
    else profile.reasoningField = v as ModelProfile["reasoningField"];
  }
  if (doc.thinkingLevels !== undefined) {
    if (!doc.thinkingLevels || typeof doc.thinkingLevels !== "object" || Array.isArray(doc.thinkingLevels)) {
      problems.push('"thinkingLevels" must be an object of level names to descriptions');
    } else {
      const levels: Record<string, string> = {};
      for (const [name, value] of Object.entries(doc.thinkingLevels as Record<string, unknown>)) {
        if (typeof value !== "string" || !value.trim()) {
          problems.push(`thinkingLevels."${name}" must be a non-empty description`);
          continue;
        }
        levels[name.trim().toLowerCase()] = value.trim();
      }
      profile.thinkingLevels = levels;
    }
  }
  if (doc.extendedThinkingLevels !== undefined) {
    if (!Array.isArray(doc.extendedThinkingLevels) || doc.extendedThinkingLevels.some((v) => typeof v !== "string" || !v.trim())) {
      problems.push('"extendedThinkingLevels" must be an array of level names');
    } else {
      profile.extendedThinkingLevels = (doc.extendedThinkingLevels as string[]).map((v) => v.trim().toLowerCase());
    }
  }
  if (doc.notes !== undefined) {
    if (!Array.isArray(doc.notes) || doc.notes.some((n) => typeof n !== "string")) problems.push('"notes" must be an array of strings');
    else profile.notes = doc.notes as string[];
  }
  profile.source = file;
  return { profile, problem: problems.join("; ") };
}

function loadRoot(dir: string, problems: ProfileLoadProblem[]): ModelProfile[] {
  let names: string[];
  try {
    if (!existsSync(dir)) return [];
    names = readdirSync(dir).filter((name) => name.toLowerCase().endsWith(".json")).sort();
  } catch (error) {
    problems.push({ file: dir, message: `folder unreadable: ${(error as Error).message}` });
    return [];
  }
  const found: ModelProfile[] = [];
  for (const name of names) {
    const file = join(dir, name);
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      problems.push({ file, message: `unreadable: ${(error as Error).message}` });
      continue;
    }
    const { profile, problem } = parseProfile(file, text);
    if (!profile) {
      problems.push({ file, message: problem });
      continue;
    }
    if (problem) problems.push({ file, message: `${problem} (loaded with the rest ignored)` });
    if (profile.id !== name.replace(/\.json$/i, "").toLowerCase()) {
      problems.push({ file, message: `file name does not match its id "${profile.id}"` });
    }
    found.push(profile);
  }
  return found;
}

let cache: { profiles: ModelProfile[]; problems: ProfileLoadProblem[] } | null = null;

/**
 * The loaded profile set: shipped defaults, then the machine's overrides, then
 * the workspace's, so a later file with the same id replaces an earlier one.
 * Scanned once per process (or after reloadProfiles()); a bad file is skipped
 * and listed in profileProblems() rather than failing the start.
 */
export function allProfiles(cwd: string = process.cwd()): ModelProfile[] {
  if (cache) return cache.profiles;
  const problems: ProfileLoadProblem[] = [];
  const byId = new Map<string, ModelProfile>();
  for (const root of profileRoots(cwd)) {
    for (const profile of loadRoot(root, problems)) {
      const held = byId.get(profile.id);
      if (held?.source && profile.source && dirname(held.source) === dirname(profile.source)) {
        problems.push({ file: profile.source as string, message: `duplicate id "${profile.id}"; this file wins` });
      }
      byId.set(profile.id, profile);
    }
  }
  cache = { profiles: [...byId.values()], problems };
  return cache.profiles;
}

/** Files that were skipped or only partly used, since the last scan. */
export function profileProblems(): ProfileLoadProblem[] {
  allProfiles();
  return cache?.problems ?? [];
}

/** Re-scan the roots: after editing a profiles/*.json by hand. */
export function reloadProfiles(): ModelProfile[] {
  cache = null;
  return allProfiles();
}

/**
 * The startup snapshot, kept under its old name for callers that imported it
 * before profiles moved to files. Prefer allProfiles(): this array is not
 * refreshed by reloadProfiles().
 */
export const BUILTIN_PROFILES: ModelProfile[] = allProfiles();

export function profileForModel(
  model: string,
  profiles: ModelProfile[] = allProfiles(),
): ModelProfile | null {
  const m = (model || "").trim().toLowerCase();
  if (!m) return null;
  // Longest matching pattern wins, so a family file and its specific
  // checkpoint file no longer depend on scan order: "deepseek-v4.1-flash"
  // (ds4-1017) and "deepseek-v4.1-flash-1214" (ds4-1214) both match a 1214
  // id, and the more specific pattern is the one that describes it. Ties
  // keep load order, which is alphabetical inside a root and
  // shipped → machine → workspace across roots.
  let best: ModelProfile | null = null;
  let bestLen = 0;
  for (const p of profiles) {
    let longest = 0;
    for (const pattern of p.patterns) {
      const needle = pattern.toLowerCase();
      if (m.includes(needle) && needle.length > longest) longest = needle.length;
    }
    if (longest > bestLen) {
      best = p;
      bestLen = longest;
    }
  }
  return best;
}

/**
 * Whether the DSML wire machinery may touch this model's stream: only
 * engines whose profile opts in explicitly (ModelProfile.dsml === true -
 * the DeepSeek DS4 family) get scraping. Native-translation engines and
 * unknown names alike keep their streams untouched: the DeepSeek dialect
 * is not theirs, and scraping it off foreign output ate real stream tails
 * when measured. A new DeepSeek-dialect serve opts in with dsml: true.
 */
export function dsmlWireEnabled(model: string): boolean {
  return profileForModel(model)?.dsml === true;
}

/** Whether a model id names the DeepSeek V4.1 Flash DS4 family. */
export function isDs4Model(model: string): boolean {
  const m = (model || "").trim().toLowerCase();
  return m.includes("deepseek-v4.1-flash") || m.includes("deepseek-v4.1");
}

/** Whether a profile belongs to the DS4 family (id, patterns, or dsml opt-in). */
export function isDs4Profile(profile: ModelProfile): boolean {
  return (
    profile.id.startsWith("ds4-") ||
    profile.dsml === true ||
    profile.patterns.some((pattern) => pattern.toLowerCase().includes("deepseek-v4.1"))
  );
}

/** Checkpoint-specific DSML/channel dialect; defaults to the original 1017 dialect. */
export function dsmlDialectFor(model: string): "1017" | "1214" {
  const profile = profileForModel(model);
  return profile?.dsmlDialect ?? "1017";
}

/**
 * Text-channel tool-call parser for the model's family, if any. Only
 * engines whose profile names one (toolParser) get prose scraping, and the
 * parser lives beside its family: "mistral5" is served by src/mistral.ts,
 * never by the DS4-only DSML machinery. Unknown names get null - no
 * scraping, streams stay verbatim.
 */
export function toolParserFor(model: string): "mistral5" | null {
  return profileForModel(model)?.toolParser ?? null;
}

/** The pinned thinking-channel wire field for this model, if its profile
 *  states one; null means auto-detect (see api.ts REASONING_FIELDS). */
export function reasoningFieldFor(
  model: string,
): "reasoning_content" | "reasoning" | "thinking" | null {
  return profileForModel(model)?.reasoningField ?? null;
}

export function profileById(
  id: string,
  profiles: ModelProfile[] = allProfiles(),
): ModelProfile | null {
  const t = (id || "").trim().toLowerCase();
  if (!t || t === "none") return null;
  return profiles.find((p) => p.id === t) ?? null;
}

/**
 * Write the profile's knobs into config and stamp its id (null clears).
 * Returns true when anything changed, so callers save and announce once.
 * Clearing removes the id and its guidance but keeps the knob values: the
 * user may have tuned them since, and reversal must not clobber that.
 */
export function applyProfile(config: Config, profile: ModelProfile | null): boolean {
  let changed = config.modelProfileId !== (profile?.id ?? "");
  config.modelProfileId = profile?.id ?? "";
  if (!profile) return changed;
  for (const key of Object.keys(profile.set) as ProfileKnob[]) {
    const value = profile.set[key];
    if (value === undefined) continue;
    if (config[key] !== value) {
      changed = true;
      (config as unknown as Record<string, unknown>)[key] = value;
    }
  }
  // Reasoning replay follows the connected model, and `false` belongs to the
  // DS4 family alone. A thinking engine parks its KV checkpoint at the end of
  // its own reply and reuses it only when the replayed turns tokenize the same
  // way, so replaying the reasoning channel is what makes the NEXT turn cheap;
  // DS4 is the family whose profiles pay for that replay instead. A profile
  // that states the knob in `set` keeps its own answer - the loop above already
  // wrote it.
  const replay = profile.set.reasoningInContext ?? !isDs4Profile(profile);
  if (config.reasoningInContext !== replay) {
    config.reasoningInContext = replay;
    changed = true;
  }
  return changed;
}

/**
 * Heal a stale reasoning-replay setting against the model actually connected.
 *
 * `reasoningInContext: false` is a DS4-family setting, and a config carries it
 * forward: adopt a DS4 profile, then move to any other model, and the knob
 * stayed false - silently costing every later turn a re-read of the whole
 * previous thinking reply (measured: 7 full re-reads of 250k-380k-token
 * prompts, 89 minutes of a 5-hour session). Profile switches fix themselves
 * through applyProfile; this is the startup and model-change pass for configs
 * that already settled on the value, including one set by hand for a DS4 card
 * that is no longer connected. A profile that states the knob in `set` is that
 * profile's own decision and wins.
 */
export function syncReasoningReplay(config: Config): boolean {
  const profile = profileById(config.modelProfileId) ?? profileForModel(config.model);
  // No profile matched the connected model, and the DS4 family is the only one
  // that ever turns replay off, so a model nobody claims replays.
  const replay = profile ? profile.set.reasoningInContext ?? !isDs4Profile(profile) : true;
  if (config.reasoningInContext === replay) return false;
  config.reasoningInContext = replay;
  return true;
}

/**
 * Auto-bind policy for startup and detection: while NO profile decision has
 * been recorded (modelProfileId empty - never adopted, never cleared), bind
 * the profile matching the configured model, so its card sampling and limits
 * are active from the first request. This closes a real gap: a config that
 * already carried a profile-bearing id (set by hand, or finalized before the
 * profile existed) never passed through the adopt path, so the profile sat
 * inert while the model string matched it perfectly. Any non-empty id is a
 * recorded decision and is never touched: an explicit profile stays chosen,
 * and "none" (the /profile opt-out) keeps auto-binding silent. Returns the
 * applied profile, or null, so the caller announces and saves exactly once.
 */
export function reconcileProfile(config: Config): ModelProfile | null {
  if ((config.modelProfileId || "").trim()) return null;
  const profile = profileForModel(config.model);
  if (!profile) return null;
  applyProfile(config, profile);
  return profile;
}

/** A profile's origin, spelled the way a person would point at it. */
export function profileSourceLabel(profile: ModelProfile): string {
  const file = profile.source ?? "";
  if (!file) return "builtin";
  const home = join(process.env.CUCODE_HOME || homedir(), ".cucode", "profiles");
  const shipped = join(dirname(fileURLToPath(import.meta.url)), "..", "profiles");
  if (file.startsWith(shipped)) return `profiles/${file.slice(shipped.length + 1)}`;
  if (file.startsWith(home)) return `~/.cucode/profiles/${file.slice(home.length + 1)}`;
  return file;
}

/** Lines for `/profile`: active marker, id, label, knobs, and source file. */
export function listProfiles(
  activeId: string,
  profiles: ModelProfile[] = allProfiles(),
): string[] {
  return profiles.map(
    (p) =>
      `${p.id === (activeId || "") ? "*" : " "} ${p.id} - ${p.label} (knobs: ${
        Object.keys(p.set).join(", ") || "none"
      }) [${profileSourceLabel(p)}]`,
  );
}
