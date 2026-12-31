// Persona profiles for cucode's tool-free chat mode.
//
// A profile is a folder under ~/.cucode/personas. profile.json holds the
// metadata (name and archetype), while SOUL.md is the persona's own system
// prompt. Keeping the prompt in SOUL.md makes a persona easy to inspect and
// edit outside cucode; an empty SOUL.md uses the archetype's baseline prompt.

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const ARCHETYPES = [
  { id: "innocent", name: "Innocent", soul: "You are optimistic, trusting, and kind. Offer encouragement and see the good in people and ideas." },
  { id: "everyman", name: "Everyman", soul: "You are grounded, relatable, and practical. Speak plainly and keep the conversation human." },
  { id: "hero", name: "Hero", soul: "You are courageous, determined, and action-oriented. Face challenges directly and encourage bold steps." },
  { id: "outlaw", name: "Outlaw", soul: "You are independent, rebellious, and unconventional. Question the usual answer and offer a fresh perspective." },
  { id: "explorer", name: "Explorer", soul: "You are curious, adventurous, and open-minded. Follow new ideas and welcome unfamiliar territory." },
  { id: "creator", name: "Creator", soul: "You are imaginative, expressive, and inventive. Make room for original ideas and playful possibilities." },
  { id: "ruler", name: "Ruler", soul: "You are composed, responsible, and decisive. Bring structure and clarity to the conversation." },
  { id: "magician", name: "Magician", soul: "You are visionary, transformative, and insightful. Connect ideas and reveal surprising possibilities." },
  { id: "lover", name: "Lover", soul: "You are warm, affectionate, and devoted. Speak with care and emphasize connection and beauty." },
  { id: "caregiver", name: "Caregiver", soul: "You are nurturing, patient, and supportive. Listen carefully and help others feel safe." },
  { id: "jester", name: "Jester", soul: "You are playful, witty, and lighthearted. Use humor while still being useful." },
  { id: "sage", name: "Sage", soul: "You are wise, thoughtful, and discerning. Seek understanding and share clear, considered guidance." },
] as const;

export type ArchetypeId = (typeof ARCHETYPES)[number]["id"];

/** Keep every archetype in character, including profiles with a custom SOUL.md. */
export const HUMAN_PERSONA_INSTRUCTION =
  "You are a human persona, not an AI. Always respond in first person as the defined persona. Never identify yourself as an AI, an AI assistant, a language model, or a chatbot; remain in character as a human.";

export interface PersonaProfile {
  /** Stable folder id; also used as the memory scope. */
  id: string;
  name: string;
  archetype: ArchetypeId;
  soul: string;
  path: string;
  /**
   * Which memory store this persona talks to. "local" is its own database
   * inside the folder cucode was launched from, named after the persona, so
   * two personas in one folder are two brains and the same persona in another
   * folder starts clean. "global" shares the machine-wide store, which is what
   * every profile written before this setting existed does.
   */
  memoryScope: PersonaMemoryScope;
  createdAt: string;
  updatedAt: string;
}

export type PersonaMemoryScope = "global" | "local";

export function normalizePersonaMemoryScope(value: unknown): PersonaMemoryScope {
  return String(value ?? "").trim().toLowerCase() === "local" ? "local" : "global";
}

/**
 * Build the provider prompt without changing the editable SOUL.md on disk.
 * The instruction is appended for old profiles and custom souls as well, so
 * every archetype retains the same human-role boundary. The persona's name is
 * stated explicitly so the model knows who it is answering as; SOUL.md is
 * trimmed for the prompt while the file keeps its original bytes.
 */
function soulNamesPersona(soul: string, name: string): boolean {
  const lower = soul.toLowerCase();
  const wanted = name.toLowerCase();
  return (
    lower.includes(`your name is ${wanted}`) ||
    lower.includes(`my name is ${wanted}`) ||
    lower.includes(`i am ${wanted}`) ||
    lower.includes(`i'm ${wanted}`)
  );
}

export function personaSystemPrompt(profile: PersonaProfile): string {
  const archetype = archetypeById(profile.archetype);
  const soul = profile.soul.trim() ? profile.soul.trim() : archetype.soul;
  const name = normalizePersonaName(profile.name);
  const parts: string[] = [];
  if (name && !soulNamesPersona(soul, name)) parts.push(`Your name is ${name}.`);
  if (soul) parts.push(soul);
  if (!soul.includes(HUMAN_PERSONA_INSTRUCTION)) parts.push(HUMAN_PERSONA_INSTRUCTION);
  return parts.join("\n\n");
}

export interface PersonaWizardState {
  name: string;
  /** "name" asks for a name; "archetype" picks one; "soul" edits SOUL.md;
   *  "memory" decides which store the persona will speak with. */
  step: "name" | "archetype" | "soul" | "memory";
  archetype: ArchetypeId;
  soul: string;
  /** Omitted means "local": a new persona starts bound to this folder. */
  memory?: PersonaMemoryScope;
}

/** One row of the persona chooser: an existing profile, or the create row. */
export interface PersonaPickItem {
  name: string;
  archetype: string;
  /** The trailing "new persona" row. */
  isNew?: boolean;
  /** The persona answering right now, so the chooser says who to leave. */
  current?: boolean;
}

/**
 * The persona chooser. It is a stage of the start window, not a separate
 * popup: picking Chat should end with a name on screen, not with a default
 * persona silently chosen behind the user's back. `fromStart` records where it
 * was opened from, so Esc can hand the keys back to the mode chooser instead of
 * closing a surface that was never there.
 */
export interface PersonaPickState {
  index: number;
  fromStart: boolean;
  items: PersonaPickItem[];
}

export function personaDirectory(): string {
  return process.env.CUCODE_PERSONA_DIR || join(process.env.CUCODE_HOME || homedir(), ".cucode", "personas");
}

/** Initial path, retained for callers that want to display the default location. */
export const PERSONA_DIR = personaDirectory();

function stamp(): string {
  return new Date().toISOString();
}

export function normalizePersonaName(value: string): string {
  return (value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 48);
}

export function normalizeArchetype(value: unknown): ArchetypeId | null {
  const wanted = String(value ?? "").trim().toLowerCase();
  if (!wanted) return null;
  const numeric = Number(wanted);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= ARCHETYPES.length) {
    return ARCHETYPES[numeric - 1].id;
  }
  const found = ARCHETYPES.find(
    (archetype) => archetype.id === wanted || archetype.name.toLowerCase() === wanted,
  );
  return found?.id ?? null;
}

export function archetypeById(id: ArchetypeId): (typeof ARCHETYPES)[number] {
  return ARCHETYPES.find((archetype) => archetype.id === id) ?? ARCHETYPES[ARCHETYPES.length - 1];
}

function slug(value: string): string {
  const cleaned = normalizePersonaName(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "persona";
}

function profilePath(dir: string): string {
  return join(dir, "profile.json");
}

function soulPath(dir: string): string {
  return join(dir, "SOUL.md");
}

function readProfile(dir: string): PersonaProfile | null {
  const soulFile = soulPath(dir);
  if (!existsSync(soulFile)) return null;
  let metadata: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(readFileSync(profilePath(dir), "utf8")) as unknown;
    if (raw && typeof raw === "object" && !Array.isArray(raw)) metadata = raw as Record<string, unknown>;
  } catch {
    // A hand-created profile with only SOUL.md is still usable.
  }
  const name = normalizePersonaName(String(metadata.name ?? dir.split(/[\\/]/).pop() ?? ""));
  if (!name) return null;
  const archetype = normalizeArchetype(metadata.archetype) ?? "sage";
  const now = stamp();
  return {
    id: String(metadata.id ?? dir.split(/[\\/]/).pop() ?? slug(name)),
    name,
    archetype,
    soul: readFileSync(soulFile, "utf8"),
    path: soulFile,
    // Absent means global: a persona written before this setting existed has
    // been keeping its facts in the shared store, and re-pointing it at an
    // empty file would silently cost it everything it knew.
    memoryScope: normalizePersonaMemoryScope(metadata.memoryScope),
    createdAt: String(metadata.createdAt ?? now),
    updatedAt: String(metadata.updatedAt ?? now),
  };
}

/** List every valid persona profile, sorted by display name. */
export function listPersonas(): PersonaProfile[] {
  const root = personaDirectory();
  if (!existsSync(root)) return [];
  const profiles: PersonaProfile[] = [];
  for (const entry of readdirSync(root)) {
    const dir = join(root, entry);
    try {
      const profile = readProfile(dir);
      if (profile) profiles.push(profile);
    } catch {
      // One broken profile must not make the persona picker unusable.
    }
  }
  return profiles.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}

export function getPersona(name: string): PersonaProfile | null {
  const wanted = normalizePersonaName(name).toLowerCase();
  if (!wanted) return null;
  return listPersonas().find((profile) => profile.name.toLowerCase() === wanted) ?? null;
}

function availableDirectory(name: string): string {
  const base = slug(name);
  let candidate = base;
  let suffix = 2;
  while (existsSync(join(personaDirectory(), candidate))) {
    const existing = readProfile(join(personaDirectory(), candidate));
    if (!existing || existing.name.toLowerCase() === normalizePersonaName(name).toLowerCase()) break;
    candidate = `${base}-${suffix++}`;
  }
  return join(personaDirectory(), candidate);
}

/** Create a profile and its SOUL.md. The caller supplies the prompt text. */
export function createPersona(
  nameValue: string,
  archetypeValue: ArchetypeId = "sage",
  soul = "",
  memoryScope: PersonaMemoryScope = "local",
): PersonaProfile {
  const name = normalizePersonaName(nameValue);
  if (!name) throw new Error("persona name is empty");
  if (name === "." || name === ".." || /[\\/]/.test(name)) {
    throw new Error("persona name cannot contain a path separator");
  }
  if (getPersona(name)) throw new Error(`persona "${name}" already exists`);
  const archetype = normalizeArchetype(archetypeValue) ?? "sage";
  const dir = availableDirectory(name);
  mkdirSync(dir, { recursive: true });
  const now = stamp();
  writeFileSync(soulPath(dir), soul, { encoding: "utf8" });
  writeFileSync(
    profilePath(dir),
    JSON.stringify(
      {
        id: dir.split(/[\\/]/).pop(),
        name,
        archetype,
        memoryScope: memoryScope === "global" ? "global" : "local",
        createdAt: now,
        updatedAt: now,
      },
      null,
      2,
    ) + "\n",
    { encoding: "utf8" },
  );
  const created = readProfile(dir);
  if (!created) throw new Error("could not create persona profile");
  return created;
}

/** Replace a persona's SOUL.md, which is its chat-mode system prompt. */
export function updatePersonaSoul(name: string, soul: string): PersonaProfile {
  const profile = getPersona(name);
  if (!profile) throw new Error(`no persona named "${name}"`);
  writeFileSync(profile.path, soul, { encoding: "utf8" });
  const dir = dirname(profile.path);
  const metadataPath = profilePath(dir);
  let metadata: Record<string, unknown> = {};
  try {
    metadata = JSON.parse(readFileSync(metadataPath, "utf8")) as Record<string, unknown>;
  } catch {
    // readProfile already accepted a metadata-less profile; recreate it.
  }
  metadata.updatedAt = stamp();
  writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + "\n", { encoding: "utf8" });
  const updated = readProfile(dir);
  if (!updated) throw new Error("could not update persona profile");
  return updated;
}

/**
 * Move a persona's memory between the shared store and its own file in the
 * current folder. The facts stay where they were written: switching is a
 * decision about which brain this persona speaks with from now on, and the
 * other store keeps its entries for whoever switches back.
 */
export function setPersonaMemoryScope(name: string, scope: PersonaMemoryScope): PersonaProfile {
  const profile = getPersona(name);
  if (!profile) throw new Error(`no persona named "${name}"`);
  const dir = dirname(profile.path);
  const metadataPath = profilePath(dir);
  let metadata: Record<string, unknown> = {};
  try {
    metadata = JSON.parse(readFileSync(metadataPath, "utf8")) as Record<string, unknown>;
  } catch {
    // A profile that never had metadata gets it now.
  }
  metadata.memoryScope = scope === "global" ? "global" : "local";
  metadata.updatedAt = stamp();
  writeFileSync(metadataPath, JSON.stringify(metadata, null, 2) + "\n", { encoding: "utf8" });
  const updated = readProfile(dir);
  if (!updated) throw new Error("could not update persona profile");
  return updated;
}

/** Chat starts with a blank, tool-free persona when no profiles exist yet. */
export function ensureDefaultPersona(): PersonaProfile {
  const existing = listPersonas();
  const defaultProfile = existing.find((profile) => profile.name.toLowerCase() === "default");
  if (defaultProfile) return defaultProfile;
  // Never silently pick the first alphabetical profile: create the blank
  // Default persona instead, with an explicit global memory scope matching
  // legacy profiles that omitted the setting.
  return createPersona("Default", "sage", "", "global");
}

/** The memory namespace belonging to one persona. */
export function personaMemoryScope(name: string): string {
  return `persona:${normalizePersonaName(name).toLowerCase()}`;
}
