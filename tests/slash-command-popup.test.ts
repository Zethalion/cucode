import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { handleKey } from "../src/dispatch";
import { state } from "../src/sessions";
import { renderSlashPopup } from "../src/ui";

const previous = {
  input: state.input,
  cursor: state.cursor,
  history: state.history,
  historyIndex: state.historyIndex,
  draft: state.draft,
  slashCycle: state.slashCycle,
  slashPopup: state.slashPopup,
  filePopup: state.filePopup,
  startScreen: state.startScreen,
  personaPick: state.personaPick,
  personaWizard: state.personaWizard,
  cucodeMode: state.cucodeMode,
};

afterAll(() => {
  Object.assign(state, previous);
});

beforeEach(() => {
  state.startScreen = false;
  state.personaPick = null;
  state.personaWizard = null;
  state.menu = null;
  state.filePopup = null;
  state.slashPopup = null;
  state.suggestions = null;
  state.input = "";
  state.cursor = 0;
  state.history = [];
  state.historyIndex = 0;
  state.draft = null;
  state.slashCycle = null;
  state.cucodeMode = "code";
});

const strip = (value: string): string => value.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("slash command typeahead", () => {
  test("typing / opens the picker and narrows it as the command is typed", () => {
    handleKey({ kind: "char", ch: "/" });
    expect(state.slashPopup).not.toBeNull();
    expect(state.slashPopup!.matches).toContain("help");

    for (const ch of ["c", "o", "n"]) handleKey({ kind: "char", ch });
    expect(state.slashPopup?.query).toBe("con");
    expect(state.slashPopup?.matches).toContain("config");
    expect(state.slashPopup?.matches.every((name) => name.startsWith("con"))).toBe(true);
  });

  test("arrows browse commands and Esc closes the picker", () => {
    handleKey({ kind: "char", ch: "/" });
    const popup = state.slashPopup!;
    const first = popup.index;
    handleKey({ kind: "down" });
    expect(state.slashPopup?.index).toBe((first + 1) % popup.matches.length);
    handleKey({ kind: "esc" });
    expect(state.slashPopup).toBeNull();
  });

  test("Enter runs the highlighted command and records it in history", () => {
    state.input = "/";
    state.cursor = 1;
    state.slashPopup = { query: "", matches: ["definitely-not-a-command"], index: 0 };
    handleKey({ kind: "enter" });
    expect(state.history).toEqual(["/definitely-not-a-command"]);
    expect(state.slashPopup).toBeNull();
  });

  test("Tab inserts the highlighted command and repeated Tab cycles", () => {
    state.input = "/";
    state.cursor = 1;
    state.slashPopup = { query: "", matches: ["help", "quit"], index: 1 };
    handleKey({ kind: "tab" });
    expect(state.input).toBe("/quit");
    expect(state.history).toEqual([]);
    expect(state.slashPopup?.index).toBe(1);
    handleKey({ kind: "tab" });
    expect(state.input).toBe("/help");
    expect(state.slashPopup?.index).toBe(0);
    expect(state.history).toEqual([]);
  });

  test("the renderer marks the selection and exposes clickable rows", () => {
    const rendered = renderSlashPopup({ query: "", matches: ["help", "quit"], index: 1 }, 60, 20);
    const plain = rendered.lines.map(strip);
    expect(plain.some((line) => line.includes("commands"))).toBe(true);
    expect(plain.some((line) => line.includes("▸ quit"))).toBe(true);
    expect(rendered.regions).toEqual([
      { row: 1, index: 0 },
      { row: 2, index: 1 },
    ]);
  });
});
