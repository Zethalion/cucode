import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "cucode-personas-test-"));
const previous = process.env.CUCODE_PERSONA_DIR;
process.env.CUCODE_PERSONA_DIR = join(root, "personas");
const personas = await import("../src/plugins/personaProfiles");

afterAll(() => {
  if (previous === undefined) delete process.env.CUCODE_PERSONA_DIR;
  else process.env.CUCODE_PERSONA_DIR = previous;
  rmSync(root, { recursive: true, force: true });
});

describe("persona profiles", () => {
  test("the twelve classic archetypes are available", () => {
    expect(personas.ARCHETYPES).toHaveLength(12);
    expect(personas.normalizeArchetype("7")).toBe("ruler");
    expect(personas.normalizeArchetype("explorer")).toBe("explorer");
    expect(personas.normalizeArchetype("not-an-archetype")).toBeNull();
  });

  test("a profile stores metadata and its own SOUL.md", () => {
    const created = personas.createPersona("Alice", "explorer", "You explore new ideas.");
    expect(created.name).toBe("Alice");
    expect(created.archetype).toBe("explorer");
    expect(readFileSync(created.path, "utf8")).toBe("You explore new ideas.");
    expect(personas.getPersona("alice")?.name).toBe("Alice");
    expect(personas.listPersonas()).toHaveLength(1);

    personas.updatePersonaSoul("Alice", "A revised soul.");
    expect(personas.getPersona("Alice")?.soul).toBe("A revised soul.");
  });

  test("the default persona starts with an empty prompt", () => {
    personas.createPersona("Default", "sage", "");
    const blank = personas.ensureDefaultPersona();
    expect(blank.name).toBe("Default");
    expect(blank.soul).toBe("");
  });

  test("every archetype prompt keeps the human persona instruction", () => {
    for (const archetype of personas.ARCHETYPES) {
      const profile = {
        id: archetype.id,
        name: archetype.name,
        archetype: archetype.id,
        soul: archetype.soul,
        path: "",
        memoryScope: "global" as const,
        createdAt: "",
        updatedAt: "",
      };
      const prompt = personas.personaSystemPrompt(profile);
      expect(prompt).toContain(archetype.soul);
      expect(prompt).toContain(personas.HUMAN_PERSONA_INSTRUCTION);
      expect(profile.soul).toBe(archetype.soul);
      const fallback = personas.personaSystemPrompt({ ...profile, soul: "" });
      expect(fallback).toContain(archetype.soul);
      expect(fallback).toContain(personas.HUMAN_PERSONA_INSTRUCTION);
    }
  });

  test("the prompt names the persona and trims SOUL whitespace", () => {
    const profile = {
      id: "jane",
      name: "Jane",
      archetype: "lover" as const,
      soul: "  Warm soul.  \n",
      path: "",
      memoryScope: "global" as const,
      createdAt: "",
      updatedAt: "",
    };
    const prompt = personas.personaSystemPrompt(profile);
    expect(prompt).toContain("Your name is Jane.");
    expect(prompt).toContain("Warm soul.");
    expect(prompt).not.toContain("  Warm soul.  ");
    expect(prompt).toContain(personas.HUMAN_PERSONA_INSTRUCTION);
    expect(profile.soul).toBe("  Warm soul.  \n");
  });

  test("a SOUL that already names the persona does not duplicate the name line", () => {
    const profile = {
      id: "jane",
      name: "Jane",
      archetype: "lover" as const,
      soul: "My name is Jane. Warm soul.",
      path: "",
      memoryScope: "global" as const,
      createdAt: "",
      updatedAt: "",
    };
    const prompt = personas.personaSystemPrompt(profile);
    expect(prompt).toContain("My name is Jane.");
    expect(prompt).not.toContain("Your name is Jane.");
  });

  test("ensureDefaultPersona creates Default instead of picking the first profile", () => {
    const defaultProfile = personas.getPersona("Default");
    if (defaultProfile) rmSync(dirname(defaultProfile.path), { recursive: true, force: true });
    const fallback = personas.ensureDefaultPersona();
    expect(fallback.name).toBe("Default");
    expect(fallback.name).not.toBe("Alice");
    expect(personas.listPersonas().some((profile) => profile.name === "Alice")).toBe(true);
  });
});

