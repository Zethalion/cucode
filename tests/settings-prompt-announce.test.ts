import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config, loadConfig } from "../src/config";
import { applySavedSettingsPrompt } from "../src/sessions";

// Mid-session tool switches must not rewrite the head system message (that
// is the provider's cached prefix); the change rides to the model as a
// system message appended at the end of the conversation instead. Anything
// else that moves inside the head - base prompt, memory, skills, profile -
// rebuilds it anyway, tool line included, and no tail message is added.

const scratch = mkdtempSync(join(tmpdir(), "cucfg-announce-"));
// The global config singleton is shared across test files in one bun process:
// snapshot it and restore on exit so nothing leaks downstream.
const configSnapshot = { ...config };

/** The shipped settings, with the prompt's dynamic sections silenced. */
function quietConfig(toolStates: Record<string, boolean>): void {
  Object.assign(config, loadConfig(scratch), {
    toolStates,
    memoryEnabled: false,
    skillsEnabled: false,
    modelProfileId: "",
  });
}

function headFor(toolStates: Record<string, boolean>): string {
  quietConfig(toolStates);
  // systemPromptText is not exported per se; build the head the same way the
  // session start does, through applySavedSettingsPrompt on a fresh tab.
  const st = { messages: [{ role: "system", content: "" }], tokensUsed: 0 } as any;
  applySavedSettingsPrompt(st, Object.keys(toolStates));
  return String(st.messages[0].content);
}

describe("applySavedSettingsPrompt", () => {
  test("a tools-only change mid-session freezes the head and appends the note", () => {
    quietConfig({});
    const head = headFor({});
    const st = { messages: [{ role: "system", content: head }], tokensUsed: 0 } as any;
    st.messages.push({ role: "user", content: "go" });
    quietConfig({ grep: false });
    applySavedSettingsPrompt(st, []);
    expect(st.messages[0].content).toBe(head); // byte-identical head
    const tail = st.messages[st.messages.length - 1];
    expect(tail.role).toBe("system");
    expect(String(tail.content)).toContain("Tool switches changed this session:");
    expect(String(tail.content)).toContain("grep");
    expect(st.messages.length).toBe(3); // no extra messages
  });

  test("a repeated toggle replaces the tail note instead of stacking", () => {
    quietConfig({});
    const head = headFor({});
    const st = { messages: [{ role: "system", content: head }], tokensUsed: 0 } as any;
    st.messages.push({ role: "user", content: "go" });
    quietConfig({ grep: false });
    applySavedSettingsPrompt(st, []);
    quietConfig({});
    applySavedSettingsPrompt(st, ["grep"]);
    expect(st.messages.length).toBe(3);
    const tail = String(st.messages[2].content);
    expect(tail).toContain("now available: grep");
  });

  test("a base-prompt edit mid-session rebuilds the head, no tail note", () => {
    quietConfig({});
    const head = headFor({});
    const st = { messages: [{ role: "system", content: head }], tokensUsed: 0 } as any;
    st.messages.push({ role: "user", content: "go" });
    config.systemPrompt = "You are cucode, rebuilt.";
    config.toolStates = { grep: false };
    applySavedSettingsPrompt(st, []);
    expect(st.messages[0].content).toContain("You are cucode, rebuilt.");
    expect(st.messages[0].content).toContain("Switched off in settings");
    expect(st.messages.length).toBe(2);
  });

  test("before the conversation starts, a tool switch rebuilds the head freely", () => {
    quietConfig({});
    const st = { messages: [{ role: "system", content: "" }], tokensUsed: 0 } as any;
    quietConfig({ shell: false });
    applySavedSettingsPrompt(st, []);
    expect(String(st.messages[0].content)).toContain("Switched off in settings");
    expect(st.messages.length).toBe(1);
  });

  test("a save that changes nothing relevant is inert", () => {
    quietConfig({ grep: false });
    const head = headFor({ grep: false });
    const st = { messages: [{ role: "system", content: head }], tokensUsed: 0 } as any;
    st.messages.push({ role: "user", content: "go" });
    applySavedSettingsPrompt(st, ["grep"]);
    expect(st.messages.length).toBe(2);
    expect(st.messages[0].content).toBe(head);
  });
});

afterAll(() => {
  for (const key of Object.keys(config) as (keyof typeof config)[]) delete (config as any)[key];
  Object.assign(config, configSnapshot);
});
