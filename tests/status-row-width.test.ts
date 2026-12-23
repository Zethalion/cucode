import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderScreen, type ScreenState, type TabInfo } from "../src/ui";
import { displayWidth } from "../src/text";

const strip = (text: string) =>
  text
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[0-9;?]*[A-Za-z~]/g, "");

const session = (label: string, index: number): TabInfo => ({
  kind: "session",
  label,
  index,
  active: index === 0,
  streaming: false,
});
const view = (name: "chat" | "stats", active: boolean): TabInfo => ({
  kind: "view",
  view: name,
  label: name === "chat" ? "Chat" : "Stats",
  active,
  streaming: false,
});

const config = loadConfig();
config.extendedSessionView = true;

const entries = Array.from({ length: 120 }, (_, i) => ({
  kind: "assistant" as const,
  text: `reply ${String(i + 1).padStart(3, "0")}\nsecond\nthird\nfourth`,
}));

const frame = (over: Partial<ScreenState>): ScreenState =>
  ({
    cols: 100,
    rows: 30,
    config,
    entries,
    input: "",
    cursor: 0,
    menu: null,
    speed: null,
    usedTokens: 77843,
    streaming: false,
    scrollOffset: 0,
    queueCount: 0,
    confirm: null,
    filePopup: null,
    suggestions: null,
    tabs: [session("glimmer tetris supreme edition", 0)],
    tabScroll: 0,
    sessionTabs: [view("chat", true), view("stats", false)],
    sessionTabScroll: 0,
    ...over,
  }) as ScreenState;

/**
 * The frame's last row must never occupy the terminal's final column.
 *
 * Terminals that wrap immediately (Windows Terminal/ConPTY — the class named in
 * the comment above rowUpdate in ui.ts) park the cursor one line past a row that
 * fills the last column. Everywhere above the bottom that is harmless, because
 * the next write repositions. On the LAST row the cursor lands past the bottom
 * and the screen scrolls up one line — and because drawNow's row diff only
 * repaints rows whose text changed, the header rows pushed off the top are never
 * restored. That is the PgUp/PgDn bug: the status readout is the frame's last
 * row, and the `↑offset` segment is what pushes it into the final column at
 * ordinary widths — so typing looked fine while every scroll press ate another
 * top line. A narrow terminal overflows the margin on the plain readout alone,
 * which is why the guard is unconditional rather than scroll-only.
 */
describe("status row width", () => {
  for (const cols of [60, 80, 100, 120, 140]) {
    for (const scrollOffset of [0, 9, 27, 54, 1234, 98765]) {
      test(`last row stays short of the margin (cols=${cols}, offset=${scrollOffset})`, () => {
        const screen = renderScreen(frame({ cols, scrollOffset }));
        expect(screen.lines.length).toBe(30);
        const last = screen.lines[screen.lines.length - 1];
        const cells = displayWidth(strip(last));
        expect(cells).toBeLessThan(cols);
        for (const [index, line] of screen.lines.entries()) {
          if (index === screen.lines.length - 1) continue;
          expect(displayWidth(strip(line))).toBeLessThanOrEqual(cols);
        }
      });
    }
  }

  test("a long status note also keeps clear of the margin", () => {
    const screen = renderScreen(
      frame({ cols: 100, scrollOffset: 4321, statusNote: "x".repeat(400) }),
    );
    const last = screen.lines[screen.lines.length - 1];
    expect(displayWidth(strip(last))).toBeLessThan(100);
  });

  test("a trailing status note also keeps clear of the margin", () => {
    for (let noteLength = 1; noteLength <= 40; noteLength += 1) {
      const screen = renderScreen(
        frame({ cols: 100, scrollOffset: 4321, statusNote: "n".repeat(noteLength) }),
      );
      const last = screen.lines[screen.lines.length - 1];
      expect(displayWidth(strip(last))).toBeLessThan(100);
    }
  });

  test("the scroll readout only appears while scrolled", () => {
    const plain = strip(renderScreen(frame({ cols: 140, scrollOffset: 0 })).lines.at(-1)!);
    const scrolled = strip(renderScreen(frame({ cols: 140, scrollOffset: 4321 })).lines.at(-1)!);
    expect(plain).not.toContain("↑");
    expect(scrolled).toContain("↑4321");
    // The segment is what pushes the row to the margin, so it must cost width.
    expect(displayWidth(scrolled)).toBeGreaterThan(displayWidth(plain));
  });
});
