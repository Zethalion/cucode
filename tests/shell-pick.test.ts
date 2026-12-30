import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderScreen, renderShellPick, statusSegments, type ScreenState } from "../src/ui";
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

describe("tool-shell picker", () => {
  test("the status row exposes a shell-segment click region", () => {
    const screen = renderScreen(base);
    const region = screen.clickRegions.find((r) => r.shellPick);
    expect(region).toBeDefined();
    expect(region!.start).toBe(screen.lines.length); // the status row
    const segs = statusSegments(base);
    expect(region!.xStart).toBeGreaterThan(displayWidthOf(segs.speed));
    const statusLine = strip(screen.lines[screen.lines.length - 1]);
    const at = statusLine.slice(region!.xStart! - 1, region!.xEnd! - 1);
    expect(at).toBe(segs.shell); // the region covers exactly the shell word
  });

  test("open picker lists both shells and marks the selection", () => {
    const screen = renderScreen({ ...base, shellPick: { index: 1 } });
    const text = screen.lines.map(strip).join("\n");
    expect(text).toContain("tool shell");
    expect(text).toContain("▸ PowerShell");
    expect(text).toContain("  Git Bash");
    expect(text).toContain("Enter set · Esc close");
  });

  test("option rows are clickable with the right indices", () => {
    const screen = renderScreen({ ...base, shellPick: { index: 0 } });
    const options = screen.clickRegions.filter((r) => r.shellPickOption !== undefined);
    expect(options.map((r) => r.shellPickOption)).toEqual([0, 1]);
    // Rows are distinct and inside the screen.
    expect(options[0]!.start).not.toBe(options[1]!.start);
    expect(options[1]!.end).toBeLessThan(screen.lines.length);
    const firstOptionRow = screen.lines.findIndex((line) => strip(line).includes("▸ Git Bash")) + 1;
    expect(options[0]!.start).toBe(firstOptionRow);
  });

  test("the open picker floats immediately above the input without moving it", () => {
    const closed = renderScreen(base);
    const open = renderScreen({ ...base, shellPick: { index: 0 } });
    expect(open.lines.length).toBe(closed.lines.length);
    expect(open.lines.at(-2)).toBe(closed.lines.at(-2)); // input row stays put
    expect(open.lines[1]).toBe(closed.lines[1]); // chat outside the box stays put
    const bottomBorderRow = open.lines.findIndex((line) => strip(line).includes("└")) + 1;
    const inputRow = open.lines.findIndex((line) => strip(line).includes("❯")) + 1;
    expect(bottomBorderRow).toBe(inputRow - 1);
  });

  test("every box row has the same display width as the borders", () => {
    const pick = renderShellPick(0, 100);
    expect(pick.boxLines.map((line) => displayWidth(strip(line)))).toEqual(
      pick.boxLines.map(() => pick.width),
    );
  });

  test("no picker regions when closed", () => {
    const screen = renderScreen(base);
    expect(screen.clickRegions.some((r) => r.shellPickOption !== undefined)).toBe(false);
    expect(screen.lines.map(strip).join("\n")).not.toContain("tool shell");
  });
});

function displayWidthOf(s: string): number {
  return s.length; // ASCII segments in this test
}
