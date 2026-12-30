import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderScreen, renderThinkPick, statusSegments, thinkingLevelColor, type ScreenState } from "../src/ui";
import { displayWidth } from "../src/text";

const config = loadConfig();

const base: ScreenState = {
  cols: 100,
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
  confirm: null,
  filePopup: null,
  suggestions: null,
  statusNote: "",
  imagePopup: null,
  tabs: [{ kind: "session", label: "new", index: 0, active: true, streaming: false }],
  tabScroll: 0,
  sessionPopup: null,
  menu: null,
};

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const levels = ["auto", "none", "low", "medium", "high", "max"] as const;

describe("thinking-level picker", () => {
  test("the status row exposes a think-segment click region covering its own text", () => {
    const cfg = { ...config, thinkingLevel: "high" };
    const screen = renderScreen({ ...base, config: cfg });
    const region = screen.clickRegions.find((r) => r.thinkPick);
    expect(region).toBeDefined();
    expect(region!.start).toBe(screen.lines.length); // the status row
    const segs = statusSegments({ ...base, config: cfg });
    const statusLine = strip(screen.lines[screen.lines.length - 1]);
    const at = statusLine.slice(region!.xStart! - 1, region!.xEnd!);
    expect(at).toBe(segs.thinking);
  });

  test("chat mode drops the think readout and its click region", () => {
    const screen = renderScreen({ ...base, cucodeMode: "chat", persona: "Nadia" });
    expect(screen.clickRegions.some((r) => r.thinkPick)).toBe(false);
    expect(strip(screen.lines[screen.lines.length - 1])).not.toContain("think");
  });

  test("levels wear the blue-green-yellow-orange-red-purple palette and auto bright white", () => {
    expect(thinkingLevelColor("auto")).toBe("\x1b[97m");
    expect(thinkingLevelColor("none")).toBe("\x1b[38;2;0;135;255m"); // blue
    expect(thinkingLevelColor("low")).toBe("\x1b[38;2;0;200;0m"); // green
    expect(thinkingLevelColor("medium")).toBe("\x1b[38;2;255;255;0m"); // yellow
    expect(thinkingLevelColor("high")).toBe("\x1b[38;2;255;165;0m"); // orange
    expect(thinkingLevelColor("xhigh")).toBe("\x1b[38;2;255;0;0m"); // red
    expect(thinkingLevelColor("max")).toBe("\x1b[38;2;175;0;255m"); // purple
    const shades = ["none", "low", "medium", "high", "xhigh", "max"].map(thinkingLevelColor);
    expect(new Set(shades).size).toBe(shades.length);
  });

  test("the status row paints the think segment in its level colour", () => {
    for (const level of ["auto", "none", "low", "medium", "high", "xhigh", "max"]) {
      const cfg = { ...config, thinkingLevel: level };
      const screen = renderScreen({ ...base, config: cfg });
      const status = screen.lines[screen.lines.length - 1];
      expect(status).toContain(`${thinkingLevelColor(level)}think ${level}`);
    }
  });

  test("open picker lists the levels in their colours and marks the selection", () => {
    const pick = renderThinkPick(2, levels, 100);
    const text = pick.lines.map(strip).join("\n");
    expect(text).toContain("thinking level");
    expect(text).toContain("▸ low");
    expect(text).toContain("  auto");
    expect(text).toContain("Enter set · Esc close");
    levels.forEach((level, i) => {
      expect(pick.lines[i + 1]).toContain(thinkingLevelColor(level));
    });
  });

  test("option rows are clickable with the right indices", () => {
    const screen = renderScreen({ ...base, thinkPick: { index: 3, levels } });
    const options = screen.clickRegions.filter((r) => r.thinkPickOption !== undefined);
    expect(options.map((r) => r.thinkPickOption)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(options[0]!.start).not.toBe(options[1]!.start);
    expect(options[5]!.end).toBeLessThan(screen.lines.length);
    const firstOptionRow = screen.lines.findIndex((line) => strip(line).includes("▸ medium")) + 1;
    expect(options[0]!.start).toBe(firstOptionRow - 3);
    // Only one status-row picker is drawn alongside the other.
    expect(screen.lines.map(strip).join("\n")).not.toContain("tool shell");
  });

  test("the open picker floats immediately above the input without moving it", () => {
    const closed = renderScreen(base);
    const open = renderScreen({ ...base, thinkPick: { index: 0, levels } });
    expect(open.lines.length).toBe(closed.lines.length);
    expect(open.lines.at(-2)).toBe(closed.lines.at(-2)); // input row stays put
    expect(open.lines[1]).toBe(closed.lines[1]); // chat outside the box stays put
    expect(open.lines.map(strip).join("\n")).toContain("thinking level");
    const bottomBorderRow = open.lines.findIndex((line) => strip(line).includes("└")) + 1;
    const inputRow = open.lines.findIndex((line) => strip(line).includes("❯")) + 1;
    expect(bottomBorderRow).toBe(inputRow - 1);
  });

  test("every box row has the same display width as the borders", () => {
    const pick = renderThinkPick(0, levels, 100);
    expect(pick.boxLines.map((line) => displayWidth(strip(line)))).toEqual(
      pick.boxLines.map(() => pick.width),
    );
  });

  test("no picker regions when closed", () => {
    const screen = renderScreen(base);
    expect(screen.clickRegions.some((r) => r.thinkPickOption !== undefined)).toBe(false);
    expect(screen.lines.map(strip).join("\n")).not.toContain("thinking level");
  });

  test("a mods-length list windows to nine rows centred on the selection", () => {
    const mods = ["auto", "none", ...Array.from({ length: 35 }, (_, i) => `mod${i}`)];
    // Selection deep in the list: the window follows it and clamps at the end.
    const pick = renderThinkPick(30, mods, 100);
    const text = pick.lines.map(strip).join("\n");
    expect(text).toContain("▸ mod28");
    expect(text).not.toContain("mod0");
    // The title counts what scrolled off, so the user knows the list is longer.
    expect(text).toContain("thinking level ↑ +26 +2 ↓");
    // Option rows carry absolute indices: clicking the row picks its level.
    expect(pick.optionRows.map((r) => r.option)).toEqual(mods.slice(26, 35).map((_, i) => 26 + i));
    const tail = renderThinkPick(36, mods, 100);
    expect(tail.optionRows.at(-1)!.option).toBe(36);
    expect(tail.lines.map(strip).join("\n")).toContain("↑ +28");
  });

  test("the engine's own default effort is marked on its row", () => {
    const pick = renderThinkPick(0, levels, 100, "high");
    const text = pick.lines.map(strip).join("\n");
    expect(text).toContain("high (engine default)");
    expect(text).not.toContain("max (engine default)");
  });

  test("the card's browser pane explains the highlighted level on a pink band", () => {
    const info = {
      descriptions: { high: "Think carefully through every assumption before answering." },
      extended: ["high"],
    };
    const pick = renderThinkPick(4, levels, 100, null, info);
    const raw = pick.lines.join("\n");
    const text = pick.lines.map(strip).join("\n");
    // The pane names the level and states what it does, wrapped over band rows.
    expect(text).toContain("high");
    expect(text).toContain("what this level does");
    expect(text).toContain("extended mode");
    expect(text).toContain("Think carefully through every assumption");
    // Chat-persona-window format: the tool-box band with an accent ribbon, not
    // the picker's own │ border. Pink, so it never reads as shell output.
    expect(raw).toContain("\x1b[35m▍\x1b[39m");
    expect(raw).toContain("\x1b[48;5;236m");
    expect(text).toContain("the pink band explains the ▸ row");
  });

  test("a native level carries no extended tag, and no card means no pane", () => {
    const info = { descriptions: { high: "Think hard." }, extended: ["coder"] };
    const native = renderThinkPick(4, levels, 100, null, info).lines.map(strip).join("\n");
    expect(native).toContain("what this level does");
    expect(native).not.toContain("extended mode");
    // No card entries: the plain list, exactly as before the browser existed.
    const plain = renderThinkPick(4, levels, 100).lines.map(strip).join("\n");
    expect(plain).not.toContain("what this level does");
    expect(plain).not.toContain("the pink band");
  });

  test("short terminals keep the plain list and give the rows back to chat", () => {
    const info = { descriptions: { high: "Think hard about every assumption." }, rows: 20 };
    const short = renderThinkPick(4, levels, 100, null, info).lines.map(strip).join("\n");
    expect(short).not.toContain("what this level does");
    const tall = renderThinkPick(4, levels, 100, null, { ...info, rows: 30 });
    expect(tall.lines.map(strip).join("\n")).toContain("what this level does");
  });
});
