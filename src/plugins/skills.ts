// Skills: reusable instruction packs that live on disk as markdown files.
// A session never reads a skill body: the system prompt carries only a
// compact index — three sections, one per state (enabled / dormant /
// disabled) — with each skill's name and one-line description. When a task
// clearly needs a skill the model pulls the full body on demand with the
// skill tool (see tools.ts), or the user loads it with /skill:<name>.
//
// Layout, scanned in two roots:
//   ~/.cucode/skills/<name>/SKILL.md   (global, every workspace)
//   <cwd>/.cucode/skills/<name>/SKILL.md (workspace; overrides same-name global)
// A flat <name>.md directly under a root works too. Optional frontmatter
// names the skill and describes when to load it:
//   ---
//   name: PDF reports
//   description: house style for generating PDF reports
//   ---
// Without frontmatter the name comes from the folder/file and the
// description from the first text line of the body.
//
// The per-skill state lives in config.skillStates (missing = "enabled") and
// is managed from the config menu's Skills tab.

import { closeSync, existsSync, openSync, readSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SKILL_STATES, config as liveConfig, type Config, type SkillState } from "../config";
import { estimateContextTokens } from "../api";
import { logAction, saveCurrentSession } from "../sessions";
import { addEntry, drawNow } from "../render";
import { info } from "../main";
import type { AppState } from "../main";
import type { PluginContext } from "../plugins";
import type { MenuField } from "../ui";

export interface SkillRoots {
  global: string;
  workspace: string;
}

export interface SkillInfo {
  name: string;
  description: string;
  /** The SKILL.md (or flat .md) this skill was discovered in. */
  path: string;
  source: "global" | "workspace";
  state: SkillState;
}

export function skillRoots(cwd: string): SkillRoots {
  return {
    global: join(process.env.CUCODE_HOME || homedir(), ".cucode", "skills"),
    workspace: join(cwd, ".cucode", "skills"),
  };
}

/** Read at most `bytes` of a file: building the index never needs the tail. */
function readHead(path: string, bytes = 4096): string {
  const buffer = new Uint8Array(bytes);
  let filled = 0;
  const fd = openSync(path, "r");
  try {
    while (filled < bytes) {
      const n = readSync(fd, buffer, filled, bytes - filled, filled);
      if (n <= 0) break;
      filled += n;
    }
  } finally {
    closeSync(fd);
  }
  return Buffer.from(buffer.subarray(0, filled)).toString("utf8");
}

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;

/** Split off `key: value` frontmatter; unknown keys are ignored. */
function parseFrontmatter(text: string): { meta: Record<string, string>; body: string } {
  const match = FRONTMATTER_RE.exec(text);
  if (!match) return { meta: {}, body: text };
  const meta: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/.exec(line);
    if (kv) meta[kv[1].toLowerCase()] = kv[2].trim().replace(/^["'](.*)["']$/, "$1");
  }
  return { meta, body: text.slice(match[0].length) };
}

/** Collapse whitespace, drop control chars, cap the length. */
function clean(text: string, max: number): string {
  const oneLine = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return oneLine.length > max ? `${oneLine.slice(0, max - 1)}…` : oneLine;
}

/** Fallback description: first real prose line, headings and lists skipped. */
function firstProseLine(body: string): string {
  for (const line of body.split(/\r?\n/)) {
    const text = line.trim();
    if (!text || text.startsWith("#") || text.startsWith("```")) continue;
    const prose = text.replace(/^[-*+>]\s+/, "").replace(/[*_`]/g, "").trim();
    if (prose) return prose;
  }
  return "";
}

function scanRoot(root: string, source: SkillInfo["source"], states: Record<string, SkillState>): SkillInfo[] {
  if (!existsSync(root)) return [];
  const found: SkillInfo[] = [];
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const entry of entries) {
    let file: string | null = null;
    let fallbackName = "";
    if (entry.isDirectory()) {
      const md = join(root, entry.name, "SKILL.md");
      if (existsSync(md)) {
        file = md;
        fallbackName = entry.name;
      }
    } else if (entry.isFile() && /\.md$/i.test(entry.name) && !/^readme\.md$/i.test(entry.name)) {
      file = join(root, entry.name);
      fallbackName = entry.name.replace(/\.md$/i, "");
    }
    if (!file) continue;
    let head: string;
    try {
      head = readHead(file);
    } catch {
      continue;
    }
    const { meta } = parseFrontmatter(head);
    const name = clean(meta.name || fallbackName, 64);
    if (!name) continue;
    const description = clean(meta.description || firstProseLine(head), 200) || "(no description)";
    found.push({
      name,
      description,
      path: file,
      source,
      state: SKILL_STATES.includes(states[name] ?? "enabled") ? states[name] ?? "enabled" : "enabled",
    });
  }
  return found;
}

/**
 * Scan both roots and merge by name (workspace wins), sorted for a stable
 * index. Only each file's head (frontmatter + first lines) is read — the
 * body stays on disk.
 */
export function discoverSkills(config: Config, cwd: string, roots = skillRoots(cwd)): SkillInfo[] {
  const byName = new Map<string, SkillInfo>();
  for (const skill of scanRoot(roots.global, "global", config.skillStates)) byName.set(skill.name, skill);
  for (const skill of scanRoot(roots.workspace, "workspace", config.skillStates)) byName.set(skill.name, skill);
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, "en"));
}

/**
 * The system-prompt index carries only a brief of each description — just
 * enough for the model to decide whether to load the skill. Verbose skills
 * (long frontmatter descriptions) must not bloat the frozen prefix; the
 * config-menu Skills tab still shows the full text, and the skill tool
 * delivers the whole body anyway.
 */
function brief(text: string, max = 100): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > 40 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * The compact three-section index injected into the system prompt. Empty
 * string when skills are off or none are installed, so the prompt stays
 * byte-identical for users who never touch the feature.
 */
export function renderSkillIndexBlock(config: Config, cwd: string, roots = skillRoots(cwd)): string {
  if (!config.skillsEnabled) return "";
  const skills = discoverSkills(config, cwd, roots);
  if (!skills.length) return "";

  const parts = [
    "[skills — instruction packs on disk, indexed by name only: never open a skill file yourself, load one with the skill tool (exact name) when a task clearly needs it. Internal tool: load silently, never narrate skill mechanics.]",
  ];
  const section = (title: string, lines: string[]) => {
    if (lines.length) parts.push(`${title}\n${lines.join("\n")}`);
  };
  section(
    "Available skills (load on demand when a task matches):",
    skills.filter((s) => s.state === "enabled").map((s) => `- ${s.name}: ${brief(s.description)}`),
  );
  section(
    "Dormant skills (installed but idle — load only when the user asks for one by name):",
    skills.filter((s) => s.state === "dormant").map((s) => `- ${s.name}: ${brief(s.description)}`),
  );
  section(
    "Disabled skills (the skill tool refuses them):",
    skills.filter((s) => s.state === "disabled").map((s) => `- ${s.name}`),
  );
  return parts.join("\n");
}

/**
 * On-demand body load for the skill tool. Returns a plain message (never
 * throws) for the unknown / disabled cases so the model can adapt.
 */
export function loadSkill(name: string, config: Config, cwd: string, roots = skillRoots(cwd)): string {
  const skills = discoverSkills(config, cwd, roots);
  if (!skills.length) {
    return `(no skills installed: expected <name>/SKILL.md under ${roots.global} or ${roots.workspace})`;
  }
  const wanted = name.trim().toLowerCase();
  const skill = skills.find((s) => s.name.toLowerCase() === wanted);
  if (!skill) {
    return `(no skill named "${name}". indexed skills: ${skills.map((s) => `${s.name} [${s.state}]`).join(", ")})`;
  }
  if (skill.state === "disabled") {
    return `[skill "${skill.name}" is disabled — the user can re-enable it in the config menu (Skills tab). Do not work around this.]`;
  }
  const note =
    skill.state === "dormant"
      ? `[skill "${skill.name}" is dormant: loaded because it was asked for by name.]\n`
      : "";
  const body = parseFrontmatter(readFileSync(skill.path, "utf8")).body.trim();
  return `${note}path: ${skill.path}\n\n${body}`;
}

export const manifest = {
  id: "skills",
  name: "Skills",
  version: "1.0.0",
  description: "Discovers instruction packs and owns their prompt index, tool, commands, completion, and config rows.",
  builtIn: true,
  defaultEnabled: true,
} as const;

/** Dynamic Skills config rows; discovery happens each time the menu opens. */
export function skillMenuFields(config: Config, cwd: string): MenuField[] {
  const roots = skillRoots(cwd);
  const fields: MenuField[] = [
    {
      key: "skillsEnabled",
      label: "Skills index",
      value: config.skillsEnabled ? "on" : "off",
      cycle: ["on", "off"],
      hint: "on: a compact index of installed skills rides in the system prompt; bodies stay on disk until loaded.",
    },
    {
      key: "skillsDir",
      label: "Skills home",
      value: roots.global,
      readonly: true,
      hint: "Global skills: drop a folder holding a SKILL.md here.",
    },
    {
      key: "skillsDir",
      label: "Skills ws",
      value: roots.workspace,
      readonly: true,
      hint: "Workspace skills: same layout, this project only.",
    },
  ];
  const skills = discoverSkills(config, cwd, roots);
  if (!skills.length) {
    fields.push({ key: "skillsDir", label: "Skills found", value: "0", readonly: true, hint: "No skills installed." });
  }
  for (const skill of skills) {
    fields.push({
      key: "skillState",
      label: skill.name,
      value: skill.state,
      cycle: [...SKILL_STATES],
      hint: `${skill.description} (${skill.source} skill). Space or a click cycles enabled, dormant, or disabled.`,
    });
  }
  return fields;
}

/** Apply all skill-state rows as one plugin-owned menu save. */
function saveSkillMenuFields(fields: MenuField[], config: Config): string | undefined {
  const states: Record<string, SkillState> = {};
  for (const field of fields) {
    if (field.key !== "skillState") continue;
    const value = field.value.trim().toLowerCase();
    if (!(SKILL_STATES as readonly string[]).includes(value)) {
      return `Skill "${field.label}" must be enabled, dormant or disabled.`;
    }
    states[field.label] = value as SkillState;
  }
  config.skillStates = states;
  return undefined;
}

/** Load a skill into the active conversation for the next model turn. */
function runSkillCommand(name: string, state: AppState, config: Config): void {
  if (!name) {
    info("Usage: /skill:<name>  load a skill; Tab after the colon completes names.");
    return;
  }
  if (!config.skillsEnabled) {
    info("Skills are switched off (config menu, Skills tab: Skills index off); no skill was loaded.");
    return;
  }
  const cwd = process.cwd();
  const skill = discoverSkills(config, cwd).find((candidate) => candidate.name.toLowerCase() === name.toLowerCase());
  if (!skill || skill.state === "disabled") {
    info(loadSkill(name, config, cwd));
    return;
  }
  let loaded: string;
  try { loaded = loadSkill(name, config, cwd); }
  catch (error) {
    info(`Could not load skill "${name}": ${(error as Error).message}`);
    return;
  }
  const text = `[skill "${skill.name}" loaded by /skill:]\n${loaded}`;
  addEntry({ kind: "tool", text, fileRead: true, toolName: "skill", filePath: skill.path, collapsed: true }, state);
  state.messages.push({ role: "user", content: text });
  state.tokensUsed = estimateContextTokens(state.messages);
  logAction("skill_loaded", { name: skill.name, path: skill.path });
  saveCurrentSession(state);
  info(`Loaded skill "${skill.name}". Send a prompt to use it.`);
  drawNow();
}

export function activate(ctx: PluginContext): void {
  ctx.registerConfigSchemas([
    { key: "skillsEnabled", kind: "boolean", default: true, env: "CUCODE_SKILLS" },
  ]);
  ctx.registerPromptSection({
    id: "skills",
    surfaces: ["code"],
    text: (_state, config) => renderSkillIndexBlock(config, process.cwd()),
  });
  ctx.registerTool({
    definition: {
      type: "function",
      function: {
        name: "skill",
        description: "Load one skill's full instructions on demand by exact name.",
        parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
      },
    },
    surfaces: ["code"],
    purpose: "Load one installed skill's full instructions on demand.",
    execute: (args, context) => {
      const name = String(args.name ?? "").trim();
      if (!name) throw new Error("skill requires a name");
      if (!context.config.skillsEnabled) {
        return "[skills are switched off (config menu, Skills tab: Skills index off); no skill was loaded.]";
      }
      return loadSkill(name, context.config, context.cwd);
    },
  });
  ctx.registerCommand({
    name: "skill",
    description: "load a skill into this conversation; /skill:<name> completes names",
    surfaces: ["code"],
    handler: (rest, state, context) => {
      runSkillCommand(rest.replace(/^:/, "").trim(), state, context?.config ?? liveConfig);
      return true;
    },
  });
  ctx.registerCompletionProvider({
    id: "skills",
    complete: ({ typed, config, cwd }) => {
      if (!/^skill:/i.test(typed)) return [];
      const wanted = typed.slice("skill:".length).trim().toLowerCase();
      return discoverSkills(config, cwd)
        .filter((skill) => skill.name.toLowerCase().startsWith(wanted))
        .map((skill) => `skill:${skill.name}`);
    },
  });
  ctx.registerConfigField({
    group: "Skills",
    before: "MCP",
    fields: (config, cwd) => skillMenuFields(config, cwd),
    save: (fields, config) => saveSkillMenuFields(fields, config),
  });
}
