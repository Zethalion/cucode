import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { buildStatsRows } from "../src/stats";
import { renderScreen } from "../src/ui";

const config = loadConfig();

const baseState = (over: any = {}): any => ({
  cols: 140,
  rows: 30,
  config,
  entries: [{ kind: "assistant", text: "hello there" }],
  input: "",
  cursor: 0,
  speed: 12.5,
  usedTokens: 4242,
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
  tabs: [{ kind: "session", label: "one", index: 0, active: true, streaming: false }],
  tabScroll: 0,
  sessionPopup: null,
  menu: null,
  ...over,
});

const strip = (s: string) => s.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
const rowsOf = (regions: any[], flag: string) =>
  regions.filter((r) => r[flag] === true);

describe("session stats window", () => {
  test("the ctx status segment is a click button", () => {
    const screen = renderScreen(baseState());
    const ctxRegions = rowsOf(screen.clickRegions, "ctxStats");
    expect(ctxRegions.length).toBe(1);
    const statusRow = screen.lines.length; // status renders on the last row
    expect(ctxRegions[0].start).toBe(statusRow);
    expect(ctxRegions[0].end).toBe(statusRow);
    // A click in the middle of the visible "ctx ..." text falls inside.
    const text = strip(screen.lines[statusRow - 1]);
    const hit = text.indexOf("ctx 4,242") + 3;
    expect(hit).toBeGreaterThan(0);
    expect(ctxRegions[0].xStart).toBeLessThanOrEqual(hit);
    expect(ctxRegions[0].xEnd).toBeGreaterThanOrEqual(hit);
  });

  test("opening replaces the chat with the box and its hit rows", () => {
    const statsRows = buildStatsRows({ turnSamples: [], tokensUsed: 100 });
    const screen = renderScreen(baseState({ statsRows }));
    const joined = screen.lines.map(strip).join("\n");
    expect(joined).toContain("session stats");
    expect(joined).toContain("prefill avg");
    expect(joined).toContain("Esc or click outside");
    expect(joined).not.toContain("hello there"); // chat hidden behind the window
    const boxRegions = rowsOf(screen.clickRegions, "statsBox");
    expect(boxRegions.length).toBeGreaterThanOrEqual(statsRows.length);
  });

  test("box hit rows match the drawn borders column for column", () => {
    const statsRows = buildStatsRows({ turnSamples: [], tokensUsed: 100 });
    const screen = renderScreen(baseState({ statsRows }));
    const boxRegions = rowsOf(screen.clickRegions, "statsBox");
    for (const region of boxRegions) {
      const text = strip(screen.lines[region.start - 1]);
      const bar = text.indexOf("\u2502"); // left │ of the box
      if (bar < 0) continue; // blank padding row, not part of the box
      expect(region.xStart).toBe(bar + 1);
    }
  });

  test("short terminals stay pixel-sane: status row survives", () => {
    const statsRows = buildStatsRows({ turnSamples: [], tokensUsed: 100 });
    const screen = renderScreen(baseState({ statsRows, rows: 10 }));
    expect(screen.lines.length).toBe(10);
    expect(strip(screen.lines[9])).toContain("ctx 4,242"); // status kept last
    for (const region of rowsOf(screen.clickRegions, "statsBox")) {
      expect(region.end).toBeLessThanOrEqual(9); // box never eats the status row
    }
  });

  test("closed by default: no box rows, chat visible", () => {
    const screen = renderScreen(baseState());
    expect(rowsOf(screen.clickRegions, "statsBox").length).toBe(0);
    expect(screen.lines.map(strip).join("\n")).toContain("hello there");
  });
});
