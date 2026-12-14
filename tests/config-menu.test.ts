import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderScreen, type MenuState } from "../src/ui";

const config = loadConfig();

const menuWith = (groups: MenuState["groups"], groupIndex = 0): any => ({
  cols: 140,
  rows: 30,
  config,
  entries: [{ kind: "assistant", text: "hi" }],
  input: "",
  cursor: 0,
  speed: null,
  usedTokens: 10,
  streaming: false,
  activeJobs: 0,
  scrollOffset: 0,
  queueCount: 0,
  queued: null,
  confirm: null,
  filePopup: null,
  suggestions: null,
  transcript: null,
  statusNote: "",
  imagePopup: null,
  tabs: [{ kind: "session", label: "new", index: 0, active: true, streaming: false }],
  tabScroll: 0,
  sessionPopup: null,
  menu: { open: true, groups, groupIndex, index: 0, notice: "" },
});

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("config menu popup", () => {
  test("wider than the old 64-col strip", () => {
    const screen = renderScreen(
      menuWith([{ name: "Connection", fields: [{ key: "model", label: "Model", value: "m" }] }]),
    );
    const top = screen.lines.find((l) => strip(l).includes("┌"))!;
    expect(strip(top).trimEnd().length).toBeGreaterThanOrEqual(100);
  });

  test("switch fields render as on/off pills", () => {
    const screen = renderScreen(
      menuWith([
        {
          name: "Memory",
          fields: [
            { key: "memoryEnabled", label: "Memory inject", value: "on", cycle: ["on", "off"] },
            { key: "mouseCapture", label: "Mouse capture", value: "off", cycle: ["on", "off"] },
          ],
        },
      ]),
    );
    const text = screen.lines.map(strip).join("\n");
    expect(text).toContain("● on");
    expect(text).toContain("○ off");
  });

  test("read-only rows show no selection marker or caret", () => {
    const screen = renderScreen(
      menuWith([
        {
          name: "About",
          fields: [{ key: "about", label: "Version", value: "0.1.0", readonly: true }],
        },
      ]),
    );
    const row = screen.lines.map(strip).find((l) => l.includes("Version"))!;
    expect(row).not.toContain("▸");
    expect(row).not.toContain("▏");
  });

  test("switch rows carry no text caret", () => {
    const screen = renderScreen(
      menuWith([
        {
          name: "Context",
          fields: [
            { key: "shellMode", label: "Shell mode", value: "auto", cycle: ["auto", "confirm"] },
          ],
        },
      ]),
    );
    const row = screen.lines.map(strip).find((l) => l.includes("Shell mode"))!;
    expect(row).toContain("▸"); // selectable
    expect(row).not.toContain("▏"); // but not free-text editable
  });
});
