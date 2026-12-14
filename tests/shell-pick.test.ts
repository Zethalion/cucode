import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderScreen, statusSegments, type ScreenState } from "../src/ui";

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
