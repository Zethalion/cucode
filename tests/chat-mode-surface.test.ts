import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { reasoningVisibleFor } from "../src/mode";
import { renderScreen, renderTranscriptDetailed, statusSegments, transcriptView, type Entry } from "../src/ui";

const plain = (value: string) => value.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const base = {
  cols: 100,
  rows: 34,
  config: loadConfig(),
  entries: [],
  input: "",
  cursor: 0,
  speed: null,
  usedTokens: 0,
  streaming: false,
  scrollOffset: 0,
  queueCount: 0,
  confirm: null,
  filePopup: null,
  suggestions: null,
  menu: null,
} as any;

const conversation: Entry[] = [
  { kind: "user", text: "How are you today?", t: 1 },
  { kind: "reasoning", text: "weighing the honest answer", t: 2 },
  { kind: "assistant", text: "Better than I was an hour ago.", t: 3 },
];

describe("chat mode surface", () => {
  test("code mode signs its answers cucode and follows the debugging knob", () => {
    const view = transcriptView("code", null, true, false);
    const text = plain(renderTranscriptDetailed(conversation, 80, loadConfig(), view).lines.join("\n"));
    expect(text).toMatch(/cucode\s+›/);
    expect(text).toMatch(/think\s+›/);
  });

  test("a persona signs its own answers, and its thinking stays off the screen", () => {
    // showReasoning is on for the coding agent; chat mode still hides it.
    const view = transcriptView("chat", "Nadia", true, false);
    const text = plain(renderTranscriptDetailed(conversation, 80, loadConfig(), view).lines.join("\n"));
    expect(text).toMatch(/Nadia\s+›/);
    expect(text).not.toContain("cucode");
    expect(text).not.toContain("think");
  });

  test("the renderer is told who speaks, so the same log serves both surfaces", () => {
    const code = plain(renderTranscriptDetailed(conversation, 80, loadConfig(), transcriptView("code", "Nadia", true, true)).lines.join("\n"));
    const chat = plain(renderTranscriptDetailed(conversation, 80, loadConfig(), transcriptView("chat", "Nadia", true, true)).lines.join("\n"));
    expect(code).toMatch(/cucode\s+›/);
    expect(chat).toMatch(/Nadia\s+›/);
    // Chat's own knob does expose the monologue when the person asks for it.
    expect(chat).toMatch(/think\s+›/);
  });

  test("each surface owns its thinking knob", () => {
    expect(reasoningVisibleFor("chat", true, false)).toBe(false);
    expect(reasoningVisibleFor("chat", true, true)).toBe(true);
    expect(reasoningVisibleFor("code", false, true)).toBe(false);
    expect(reasoningVisibleFor("code", true, false)).toBe(true);
  });

  test("the chat status row never advertises thinking", () => {
    const chat = statusSegments({ ...base, cucodeMode: "chat", persona: "Nadia" });
    expect(chat.thinking).toBe("");
    expect(chat.mode).toContain("Nadia");
    const code = statusSegments({ ...base, cucodeMode: "code" });
    expect(code.thinking).toContain("think");
  });

  test("a chat screen renders the persona's name and no thinking channel", () => {
    const screen = renderScreen({ ...base, cucodeMode: "chat", persona: "Nadia", entries: conversation });
    const text = screen.lines.map(plain).join("\n");
    expect(text).toMatch(/Nadia\s+›/);
    expect(text).toContain("Better than I was an hour ago.");
    expect(text).not.toContain("weighing the honest answer");
    // The status row is the frame's last line: it carries no thinking readout.
    expect(plain(screen.lines.at(-1) ?? "")).not.toContain("think");
  });

  test("the start window asks who should answer, in the same window", () => {
    const screen = renderScreen({
      ...base,
      startScreen: true,
      personaPick: {
        index: 0,
        fromStart: true,
        items: [
          { name: "Nadia", archetype: "caregiver" },
          { name: "Otto", archetype: "jester" },
          { name: "New persona", archetype: "", isNew: true },
        ],
      },
    });
    const text = screen.lines.map(plain).join("\n");
    expect(text).toContain("choose a persona");
    expect(text).toContain("1. Nadia · caregiver");
    expect(text).toContain("3. New persona");
    // The panel is the same window, but the ascii belongs to the program
    // start's first screen: the persona stage never repeats it.
    expect(text).not.toContain("▖▀▀▀");
    expect(screen.clickRegions.some((region) => region.startScreenPersona === 1)).toBe(true);
  });

  test("the new-persona wizard is drawn inside the start window too", () => {
    const screen = renderScreen({
      ...base,
      startScreen: true,
      personaWizard: { name: "", step: "name", archetype: "sage", soul: "" },
    });
    const text = screen.lines.map(plain).join("\n");
    expect(text).toContain("new persona");
    expect(text).toContain("Type a name for the persona");
    expect(text).not.toContain("▖▀▀▀");
  });

  test("the archetype step lists all twelve inside the same panel", () => {
    const screen = renderScreen({
      ...base,
      startScreen: true,
      personaWizard: { name: "Nadia", step: "archetype", archetype: "sage", soul: "" },
    });
    const text = screen.lines.map(plain).join("\n");
    expect(text).toContain("Step 1 of 3");
    for (const name of ["Innocent", "Sage", "Jester", "Caregiver"]) expect(text).toContain(name);
    expect(text).not.toContain("▖▀▀▀");
  });

  test("clicking the chat status segment asks who answers, not plan or build", () => {
    const chat = renderScreen({ ...base, cucodeMode: "chat", persona: "Nadia" });
    const chatRegion = chat.clickRegions.find((region) => region.personaToggle);
    expect(chatRegion).toBeDefined();
    expect(chatRegion?.modeToggle).toBeUndefined();
    expect(chat.clickRegions.some((region) => region.modeToggle)).toBe(false);

    const code = renderScreen({ ...base, cucodeMode: "code" });
    expect(code.clickRegions.some((region) => region.modeToggle)).toBe(true);
    expect(code.clickRegions.some((region) => region.personaToggle)).toBe(false);
  });

  test("the chooser opened mid-session is the start window, minus the wordmark", () => {
    const screen = renderScreen({
      ...base,
      startScreen: false,
      personaPick: {
        index: 0,
        fromStart: false,
        items: [
          { name: "Nadia", archetype: "caregiver", current: true },
          { name: "Otto", archetype: "jester" },
          { name: "New persona", archetype: "", isNew: true },
        ],
      },
    });
    const text = screen.lines.map(plain).join("\n");
    expect(text).toContain("choose a persona");
    expect(text).not.toContain("▖▀▀▀");
    expect(text).toContain("1. Nadia · caregiver · answering now");
    expect(text).toContain("2. Otto · jester");
    expect(text).not.toContain("Otto · jester · answering now");
    expect(screen.clickRegions.some((region) => region.personaToggle)).toBe(false);
    expect(screen.clickRegions.some((region) => region.startScreenPersona === 1)).toBe(true);
  });

  test("chat status regions line up with the row that omits thinking", () => {
    const screen = renderScreen({ ...base, cucodeMode: "chat", persona: "Nadia" });
    const row = plain(screen.lines.at(-1) ?? "");
    const shell = screen.clickRegions.find((region) => region.shellPick);
    expect(row).not.toContain("think");
    if (shell) {
      // The region must sit over the text the user can see, and the chat row
      // has one fewer segment than the code row.
      const from = shell.xStart ?? 0;
      const to = shell.xEnd ?? from;
      expect(row.slice(from - 1, to)).toContain("no tools");
    }
  });

  test("the wordmark wears the user's colour, and its last glyph is an e", () => {
    const screen = renderScreen({ ...base, startScreen: true });
    const art = screen.lines.filter((line) => /[▖▘█]/.test(line));
    expect(art.length).toBe(3);
    // The house colour is the colour the user's own lines wear, not a third
    // cyan nobody else in the app uses.
    for (const line of art) expect(line).toContain("\x1b[96m");
    const rows = art.map((line) => plain(line).trimEnd());
    // A 'c' has an empty middle row; the 'e' draws the middle line out.
    expect(rows[1].endsWith("█▀▀▀")).toBe(true);
    expect(rows[0].endsWith("▖▀▀▀")).toBe(true);
  });

  test("persona names carry the accent colour and their meta stays dim", () => {
    const screen = renderScreen({
      ...base,
      startScreen: true,
      personaPick: {
        index: 0,
        fromStart: true,
        items: [
          { name: "Nadia", archetype: "caregiver", current: true },
          { name: "Otto", archetype: "jester" },
        ],
      },
    });
    const text = screen.lines.map(plain).join("\n");
    expect(text).not.toContain("not to an assistant");
    const nadia = screen.lines.find((line) => line.includes("Nadia")) ?? "";
    const otto = screen.lines.find((line) => line.includes("Otto")) ?? "";
    // The selected name is bright, the rest are the plain accent, and what a
    // name IS (archetype, "answering now") is dim meta, never the accent.
    expect(nadia).toContain("\x1b[1;35mNadia\x1b[0m");
    expect(otto).toContain("\x1b[35mOtto\x1b[0m");
    expect(otto).toContain("\x1b[90m · jester\x1b[0m");
    expect(otto).not.toContain("\x1b[33m"); // no code-span yellow in a choice
  });
});
