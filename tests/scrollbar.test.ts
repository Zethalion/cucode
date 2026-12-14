import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderScreen, rowUpdate } from "../src/ui";

const COLS = 100;
const ROWS = 30;

function screenWith(entryCount: number, scrollOffset = 0) {
  const entries = Array.from({ length: entryCount }, (_, i) => ({
    kind: "info" as const,
    text: `transcript line ${i + 1} — long enough to be a realistic status or info entry`,
  }));

  return renderScreen({
    cols: COLS,
    rows: ROWS,
    config: loadConfig(),
    entries,
    input: "",
    cursor: 0,
    menu: null,
    speed: null,
    usedTokens: 100,
    streaming: false,
    scrollOffset,
    queueCount: 0,
    confirm: null,
    filePopup: null,
    suggestions: null,
  });
}

const strip = (line: string) => line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("scrollbar writer", () => {
  test("rowUpdate positions, erases, then writes — and never erases after", () => {
    const line = "x".repeat(COLS);
    const update = rowUpdate(4, line);

    expect(update.startsWith("\x1b[4;1H\x1b[K")).toBe(true);
    expect(update.endsWith(line)).toBe(true);
    expect(update.endsWith("\x1b[K")).toBe(false);
    // The erase is the only erase in the update, and it happens before the content.
    expect(update.split("\x1b[K").length - 1).toBe(1);
  });

  test("a full-width row is followed by an absolute move, so no wrap can shift rows", () => {
    const stream = rowUpdate(1, "a".repeat(COLS)) + rowUpdate(2, "b".repeat(COLS));
    // Every row starts with its own positioning; nothing relies on newline advancement.
    expect(stream).toBe(`\x1b[1;1H\x1b[K${"a".repeat(COLS)}\x1b[2;1H\x1b[K${"b".repeat(COLS)}`);
  });

  test("overflowing transcript draws the bar in the last column of every visible row", () => {
    const screen = screenWith(40);
    expect(screen.scrollbar).not.toBeNull();

    const barRows = screen.lines.filter((line) => /[│█]/.test(line));
    expect(barRows.length).toBe(screen.scrollbar!.height);

    for (const line of barRows) {
      const text = strip(line);
      expect(text.length).toBe(COLS);
      expect(text.endsWith("│") || text.endsWith("█")).toBe(true);
    }
  });

  test("transcript content stops one column before the bar", () => {
    const screen = screenWith(40);
    expect(screen.scrollbar).not.toBeNull();

    const barRows = screen.lines.filter((line) => /[│█]/.test(line));
    for (const line of barRows) {
      const text = strip(line);
      expect(text.length).toBe(COLS);
      // Column cols-1 is the reserved gap between content and the bar.
      expect(text[COLS - 2]).toBe(" ");
    }
  });

  test("the thumb is present and inside the track", () => {
    const screen = screenWith(40);
    const bar = screen.scrollbar!;
    expect(bar.thumbLen).toBeGreaterThanOrEqual(1);
    expect(bar.thumbTop).toBeGreaterThanOrEqual(0);
    expect(bar.thumbTop + bar.thumbLen).toBeLessThanOrEqual(bar.height);
    expect(screen.lines.join("")).toContain("█");
  });

  test("scrolling moves the thumb", () => {
    const bottom = screenWith(40, 0);
    const top = screenWith(40, bottom.scrollbar!.start);
    expect(top.scrollbar!.thumbTop).toBeLessThan(bottom.scrollbar!.thumbTop);
  });

  test("no bar while the transcript fits", () => {
    const screen = screenWith(3);
    expect(screen.scrollbar).toBeNull();
    expect(screen.lines.join("")).not.toContain("│");
  });
});
