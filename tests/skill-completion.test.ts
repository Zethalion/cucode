import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config } from "../src/config";
import { completeSlashCommand } from "../src/composer";
import { handleSlash } from "../src/commands";
import { state } from "../src/sessions";

const home = mkdtempSync(join(tmpdir(), "cucode-skill-completion-"));
const previousHome = process.env.CUCODE_HOME;
const previousSkillsEnabled = config.skillsEnabled;
const previousSkillStates = config.skillStates;
const previousMessages = state.messages;
const previousEntries = state.entries;
const previousTokensUsed = state.tokensUsed;
process.env.CUCODE_HOME = home;
config.skillsEnabled = true;
config.skillStates = {};

for (const [folder, name] of [
  ["alpha", "alpha"],
  ["alpine", "alpine"],
  ["pdf", "PDF report"],
] as const) {
  const root = join(home, ".cucode", "skills", folder);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "SKILL.md"), `---\nname: ${name}\ndescription: test skill\n---\nBODY-${name}\n`);
}

function fresh(input: string): void {
  state.input = input;
  state.cursor = input.length;
  state.slashCycle = null;
}

afterAll(() => {
  if (previousHome === undefined) delete process.env.CUCODE_HOME;
  else process.env.CUCODE_HOME = previousHome;
  config.skillsEnabled = previousSkillsEnabled;
  config.skillStates = previousSkillStates;
  state.input = "";
  state.cursor = 0;
  state.slashCycle = null;
  state.messages = previousMessages;
  state.entries = previousEntries;
  state.tokensUsed = previousTokensUsed;
  rmSync(home, { recursive: true, force: true });
});

describe("skill slash completion", () => {
  beforeEach(() => fresh("/skill:al"));

  test("Tab after the colon completes and cycles matching names", () => {
    completeSlashCommand();
    expect(state.input).toBe("/skill:alpha");
    completeSlashCommand();
    expect(state.input).toBe("/skill:alpine");
    completeSlashCommand();
    expect(state.input).toBe("/skill:alpha");
  });

  test("a skill name containing spaces is completed as one command", () => {
    fresh("/skill:pdf");
    completeSlashCommand();
    expect(state.input).toBe("/skill:PDF report");
    completeSlashCommand();
    expect(state.input).toBe("/skill:PDF report");
  });

  test("no match leaves the typed command in place", () => {
    fresh("/skill:missing");
    completeSlashCommand();
    expect(state.input).toBe("/skill:missing");
    expect(state.slashCycle).toBeNull();
  });

  test("the command adds the skill body to the active conversation", () => {
    state.messages = [];
    state.entries = [];
    handleSlash("/skill:alpha");
    expect(state.messages).toHaveLength(1);
    expect(state.messages[0].content).toContain("BODY-alpha");
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0].toolName).toBe("skill");
  });
});
