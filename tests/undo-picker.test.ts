import { describe, expect, test } from "bun:test";
import { renderUndoPopup, type UndoPopupState } from "../src/ui";

const strip = (s: string): string =>
  s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const items = (n: number, withClock = true) =>
  Array.from({ length: n }, (_, i) => ({
    turn: i + 1,
    time: withClock ? `14:0${(i % 6)}:0${i % 10}` : "",
    preview: `prompt number ${i + 1}`,
  }));

describe("renderUndoPopup", () => {
  test("titles with the turn count and lists rows with clocks", () => {
    const popup: UndoPopupState = { index: 0, items: items(2) };
    const { lines, regions } = renderUndoPopup(popup, 44, 12);
    const plain = lines.map(strip);
    expect(plain.some((l) => l.includes("undo & fork (2)"))).toBe(true);
    expect(plain.some((l) => l.includes("#  1 14:00:00  prompt number 1"))).toBe(true);
    expect(plain.some((l) => l.includes("prompt number 2"))).toBe(true);
    expect(regions.map((r) => r.index)).toEqual([0, 1]);
  });
  test("the selected row wears the marker", () => {
    const popup: UndoPopupState = { index: 1, items: items(3) };
    const { lines } = renderUndoPopup(popup, 40, 12);
    const marked = lines.map(strip).filter((l) => l.includes("\u25b8"));
    expect(marked).toHaveLength(1);
    expect(marked[0]).toContain("#  2");
  });
  test("unstamped turns keep the clock column blank", () => {
    const popup: UndoPopupState = { index: 0, items: items(1, false) };
    const { lines } = renderUndoPopup(popup, 40, 12);
    expect(
      lines.map(strip).some((l) => /#  1\s+prompt number 1/.test(l)),
    ).toBe(true);
  });
  test("long histories window around the selection and gain a bar", () => {
    const popup: UndoPopupState = { index: 40, items: items(50) };
    const { lines, regions } = renderUndoPopup(popup, 40, 20);
    const maxItems = 20 - 3 - 2 - 3; // rows - header - footer - chrome
    expect(regions).toHaveLength(maxItems);
    expect(regions[0].index).toBeGreaterThan(0);
    expect(regions[regions.length - 1].index).toBeLessThan(50);
    expect(lines.map(strip).some((l) => l.includes("\u2588"))).toBe(true);
  });
});
