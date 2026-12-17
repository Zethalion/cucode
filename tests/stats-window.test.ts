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
const statsRows = buildStatsRows({ turnSamples: [], tokensUsed: 100 });

describe("session stats window", () => {
  test("the ctx status segment is a click button", () => {
    const screen = renderScreen(baseState());
    const ctxRegions = rowsOf(screen.clickRegions, "ctxStats");
    expect(ctxRegions.length).toBe(1);
    const statusRow = screen.lines.length; // status renders on the last row
    expect(ctxRegions[0].start).toBe(statusRow);
    // A click in the middle of the visible "ctx ..." text falls inside.
    const text = strip(screen.lines[statusRow - 1]);
    const hit = text.indexOf("ctx 4,242") + 3;
    expect(hit).toBeGreaterThan(0);
    expect(ctxRegions[0].xStart).toBeLessThanOrEqual(hit);
    expect(ctxRegions[0].xEnd).toBeGreaterThanOrEqual(hit);
  });

  test("opening floats the rectangle over the chat - no border, chat stays visible", () => {
    const screen = renderScreen(baseState({ statsRows }));
    const joined = screen.lines.map(strip).join("\n");
    expect(joined).toContain("session stats");
    expect(joined).toContain("prefill avg");
    expect(joined).toContain("esc or click outside");
    // The rectangle is defined by fill, not by box-drawing lines.
    expect(joined).not.toContain("\u2502"); // no vertical border strokes
    expect(joined).not.toContain("\u250C"); // no corners
    // ...and the conversation shows through around it.
    expect(joined).toContain("hello there");
    const boxRegions = rowsOf(screen.clickRegions, "statsBox");
    expect(boxRegions.length).toBe(statsRows.length + 4); // title + pad + rows + hint
  });

  test("the fill is the input box's own background color", () => {
    const screen = renderScreen(baseState({ statsRows }));
    const boxRegions = rowsOf(screen.clickRegions, "statsBox");
    const painted = boxRegions.filter(
      (region) => screen.lines[region.start - 1].indexOf("[48;5;236m") >= 0,
    );
    expect(painted.length).toBe(boxRegions.length);
    const plain = boxRegions.map((r) => strip(screen.lines[r.start - 1]));
    expect(plain.some((l) => l.includes("requests"))).toBe(true);
  });

  test("box rows sit inside the chat area and match their hit regions", () => {
    const screen = renderScreen(baseState({ statsRows }));
    const boxRegions = rowsOf(screen.clickRegions, "statsBox");
    let lastLeft = -1;
    for (const region of boxRegions) {
      expect(region.start).toBe(region.end); // one row each
      expect(region.start).toBeGreaterThanOrEqual(2); // below the header
      expect(region.start).toBeLessThan(screen.lines.length - 1); // above status
      // The painted band and the region agree on where the box lives.
      const line = screen.lines[region.start - 1];
      const fill = line.indexOf("[48;5;236m");
      expect(fill).toBeGreaterThanOrEqual(0);
      if (lastLeft >= 0) expect(region.xStart).toBe(lastLeft); // same column every row
      lastLeft = region.xStart;
    }
    expect(boxRegions[boxRegions.length - 1].end - boxRegions[0].start).toBe(
      boxRegions.length - 1,
    ); // contiguous
  });

  test("short terminals stay pixel-sane: status and input survive", () => {
    const screen = renderScreen(baseState({ statsRows, rows: 12 }));
    expect(screen.lines.length).toBe(12);
    expect(strip(screen.lines[11])).toContain("ctx 4,242"); // status kept last
    const boxRegions = rowsOf(screen.clickRegions, "statsBox");
    for (const region of boxRegions) {
      expect(region.end).toBeLessThanOrEqual(10); // never eats input or status
    }
  });

  test("closed by default: no box rows", () => {
    const screen = renderScreen(baseState());
    expect(rowsOf(screen.clickRegions, "statsBox").length).toBe(0);
    expect(screen.lines.map(strip).join("\n")).toContain("hello there");
    expect(strip(screen.lines.map((l) => l).join("\n"))).not.toContain("session stats");
  });
});
