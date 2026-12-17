import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { buildStatsRows } from "../src/stats";
import { renderScreen, applySelection, extractSelectedText } from "../src/ui";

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

// A selection born inside the floating window never leaves it: both the
// copied text and the highlight stay inside the rectangle, no matter how
// far the drag strays. The box travels on the selection object (input.ts
// attaches it on press); clamp + span math live in ui.ts normalize-
// Selection/rowSpan, which applySelection and extractSelectedText share.
describe("selection confinement to the stats window", () => {
  const windowBox = (regions: any[]) => {
    const rows = rowsOf(regions, "statsBox");
    return {
      top: rows[0].start,
      bottom: rows[rows.length - 1].end,
      left: rows[0].xStart as number,
      right: rows[0].xEnd as number,
    };
  };
  const open = () => renderScreen(baseState({ statsRows }));

  test("copying an inside-to-inside drag yields window text only", () => {
    const screen = open();
    const box = windowBox(screen.clickRegions);
    const copied = extractSelectedText(
      screen.lines,
      { anchor: { x: box.left, y: box.top }, head: { x: box.right, y: box.bottom }, box },
      140,
    );
    const lines = copied.split("\n");
    expect(lines.length).toBe(box.bottom - box.top + 1); // one per window row
    expect(lines.length).toBeGreaterThan(10); // real content, not nothing
    expect(copied).toContain("session stats");
    expect(copied).toContain("requests:");
    expect(copied).toContain("cache avg");
    expect(copied).toContain("esc or click outside");
    expect(copied).not.toContain("hello there"); // chat beside the window
    expect(copied).not.toContain("ctx 4,242"); // status below the window
  });

  test("each copied line is at most one window-row wide", () => {
    const screen = open();
    const box = windowBox(screen.clickRegions);
    const copied = extractSelectedText(
      screen.lines,
      { anchor: { x: box.left + 2, y: box.top }, head: { x: box.right, y: box.bottom }, box },
      140,
    );
    for (const line of copied.split("\n")) {
      expect(line.length).toBeLessThanOrEqual(box.right - box.left + 1);
    }
  });

  test("endpoints dragged far outside snap back to the window", () => {
    const screen = open();
    const box = windowBox(screen.clickRegions);
    const copied = extractSelectedText(
      screen.lines,
      { anchor: { x: box.left, y: box.top }, head: { x: 140, y: 999 }, box },
      140,
    );
    const lines = copied.split("\n");
    expect(lines.length).toBe(box.bottom - box.top + 1);
    expect(copied).not.toContain("ctx 4,242");
    expect(copied).not.toContain("cucode o one"); // header above the window
    expect(copied).toContain("session stats");
  });

  test("the highlight paints exactly the window rows", () => {
    const screen = open();
    const box = windowBox(screen.clickRegions);
    const sel = {
      anchor: { x: box.left + 2, y: box.top },
      head: { x: 140, y: 999 },
      box,
    };
    const marked = applySelection(screen.lines, sel, 140);
    for (let row = 1; row <= marked.length; row += 1) {
      const inWindow = row >= box.top && row <= box.bottom;
      if (inWindow) {
        expect(marked[row - 1]).toContain("\u001b[7m");
      } else {
        // untouched rows stay byte-identical to the unselected screen
        expect(marked[row - 1]).toBe(screen.lines[row - 1]);
      }
    }
  });

  test("the mouse never crosses the window edge, even with reverse drags", () => {
    const screen = open();
    const box = windowBox(screen.clickRegions);
    const marked = applySelection(
      screen.lines,
      { anchor: { x: 140, y: 999 }, head: { x: 1, y: 1 }, box },
      140,
    );
    for (let row = 1; row <= marked.length; row += 1) {
      const inWindow = row >= box.top && row <= box.bottom;
      if (inWindow) {
        expect(marked[row - 1]).toContain("\u001b[7m");
      } else {
        // byte-identical outside (the header chip uses inverse natively,
        // so string probes would false-positive; compare against the base)
        expect(marked[row - 1]).toBe(screen.lines[row - 1]);
      }
    }
  });

  test("boxless selections keep the old full-screen semantics", () => {
    const screen = open();
    const box = windowBox(screen.clickRegions);
    const copied = extractSelectedText(
      screen.lines,
      { anchor: { x: 1, y: 1 }, head: { x: 140, y: screen.lines.length } },
      140,
    );
    // Unconfined: first row starts at the anchor column, later rows span
    // the whole screen, and text outside the window rides along.
    expect(copied).toContain("ctx 4,242");
    expect(copied).toContain("hello there");
    expect(box.bottom).toBeGreaterThan(2);
  });
});
