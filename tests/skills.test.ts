// Unit tests for the skills module: discovery reads only the frontmatter
// head, the three-state index renders correctly, and on-demand loading is
// gated by state. All roots are temp folders passed explicitly.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { loadConfig, type Config, type SkillState } from "../src/config";
import { discoverSkills, loadSkill, renderSkillIndexBlock } from "../src/plugins/skills";

const base = mkdtempSync(join(tmpdir(), "cucode-skills-"));
const roots = { global: join(base, "home-skills"), workspace: join(base, "ws", ".cucode", "skills") };

mkdirSync(join(roots.global, "pdf-report"), { recursive: true });
writeFileSync(
  join(roots.global, "pdf-report", "SKILL.md"),
  "---\nname: PDF report\ndescription: House style for PDF reports\n---\n# PDF report\nBODY-PDF-MARKER embed the logo.\n",
);
writeFileSync(
  join(roots.global, "legacy-note.md"),
  "# Notes\nFlat skill prose line.\nBODY-FLAT-MARKER\n",
);
mkdirSync(roots.workspace, { recursive: true });
mkdirSync(join(roots.workspace, "pdf-report"), { recursive: true });
writeFileSync(
  join(roots.workspace, "pdf-report", "SKILL.md"),
  "---\nname: PDF report\ndescription: Workspace override\n---\nBODY-WS-MARKER\n",
);
mkdirSync(join(roots.workspace, "ws-helper"), { recursive: true });
writeFileSync(
  join(roots.workspace, "ws-helper", "SKILL.md"),
  "---\nname: ws-helper\ndescription: Workspace helper tasks\n---\nBODY-HELPER-MARKER\n",
);
// A verbose skill: its long frontmatter description must be brief-ed down to
// a short one-liner in the system-prompt index.
mkdirSync(join(roots.global, "verbose"), { recursive: true });
writeFileSync(
  join(roots.global, "verbose", "SKILL.md"),
  `---\nname: verbose\ndescription: ${"lorem ipsum dolor sit amet consectetur ".repeat(8)}\n---\nBODY-VERBOSE-MARKER\n`,
);

const baseConfig = loadConfig();
const cfg = (skillStates: Record<string, SkillState> = {}, skillsEnabled = true): Config => ({
  ...baseConfig,
  skillsEnabled,
  skillStates,
});
const states: Record<string, SkillState> = { "legacy-note": "dormant", "ws-helper": "disabled" };
const ws = join(base, "ws");

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("skill discovery", () => {
  test("folder and flat skills are found, workspace overrides by name", () => {
    const skills = discoverSkills(cfg(states), ws, roots);
    expect(skills.map((s) => s.name)).toEqual(["legacy-note", "PDF report", "verbose", "ws-helper"]);
    const pdf = skills.find((s) => s.name === "PDF report")!;
    expect(pdf.description).toBe("Workspace override");
    expect(pdf.source).toBe("workspace");
  });

  test("flat skill without frontmatter falls back to file name and first prose line", () => {
    const [note] = discoverSkills(cfg(), ws, roots).filter((s) => s.name === "legacy-note");
    expect(note.description).toBe("Flat skill prose line.");
    expect(note.state).toBe("enabled");
  });

  test("config.skillStates drives the state, unknown names are ignored", () => {
    const skills = discoverSkills({ ...cfg(states), skillStates: { ...states, ghost: "bogus" as SkillState } }, ws, roots);
    expect(skills.find((s) => s.name === "legacy-note")!.state).toBe("dormant");
    expect(skills.find((s) => s.name === "ws-helper")!.state).toBe("disabled");
    expect(skills.find((s) => s.name === "PDF report")!.state).toBe("enabled");
  });
});

describe("skill index block", () => {
  const block = renderSkillIndexBlock(cfg(states), ws, roots);

  test("three sections, one per state", () => {
    expect(block).toContain("Available skills");
    expect(block).toContain("- PDF report: Workspace override");
    expect(block).toContain("Dormant skills");
    expect(block).toContain("- legacy-note: Flat skill prose line.");
    expect(block).toContain("Disabled skills");
    expect(block).toContain("- ws-helper");
  });

  test("disabled skills list names only, no description", () => {
    expect(block).not.toContain("Workspace helper tasks");
  });

  test("a verbose skill's index line is brief, not the full description", () => {
    const line = block.split("\n").find((l) => l.startsWith("- verbose:"))!;
    // name + ": " + at most 100 chars of description + the ellipsis.
    expect(line.length).toBeLessThanOrEqual("- verbose: ".length + 100 + 1);
    expect(line).toMatch(/…$/);
    // The full 200-char stored description must NOT ride in the prompt.
    const [verbose] = discoverSkills(cfg(states), ws, roots).filter((s) => s.name === "verbose");
    expect(block).not.toContain(verbose.description);
    expect(verbose.description.length).toBeGreaterThan(line.length);
  });

  test("no skill body text leaks into the index", () => {
    expect(block).not.toContain("BODY-PDF-MARKER");
    expect(block).not.toContain("BODY-WS-MARKER");
    expect(block).not.toContain("BODY-FLAT-MARKER");
    expect(block).not.toContain("BODY-HELPER-MARKER");
  });

  test("empty when switched off", () => {
    expect(renderSkillIndexBlock(cfg(states, false), ws, roots)).toBe("");
  });

  test("empty when nothing is installed", () => {
    const missing = { global: join(base, "nope"), workspace: join(base, "nope2") };
    expect(renderSkillIndexBlock(cfg(), ws, missing)).toBe("");
  });
});

describe("on-demand skill loading", () => {
  test("enabled skill returns its body, frontmatter stripped", () => {
    const out = loadSkill("PDF report", cfg(states), ws, roots);
    expect(out).toContain("BODY-WS-MARKER");
    expect(out).not.toContain("description:");
  });

  test("lookup is case-insensitive", () => {
    expect(loadSkill("pdf REPORT", cfg(states), ws, roots)).toContain("BODY-WS-MARKER");
  });

  test("dormant skill loads with an idle note", () => {
    const out = loadSkill("legacy-note", cfg(states), ws, roots);
    expect(out).toContain("BODY-FLAT-MARKER");
    expect(out).toContain("is dormant");
  });

  test("disabled skill is refused without loading the body", () => {
    const out = loadSkill("ws-helper", cfg(states), ws, roots);
    expect(out).toContain("is disabled");
    expect(out).not.toContain("BODY-HELPER-MARKER");
  });

  test("unknown name lists what exists", () => {
    const out = loadSkill("nope", cfg(states), ws, roots);
    expect(out).toContain('no skill named "nope"');
    expect(out).toContain("PDF report [enabled]");
  });
});
