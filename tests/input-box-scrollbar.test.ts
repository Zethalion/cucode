import { describe, expect, test } from "bun:test";
import { renderInputBox } from "../src/ui";

const doc = Array.from({ length: 12 }, (_, i) => `line${String(i + 1).padStart(2, "0")}`).join("\n");
const strip = (t: string) => t.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const barCells = (lines: string[]) => lines.map((l) => strip(l).slice(-1));

describe("input box scroll track", () => {
  test("no track while the content fits", () => {
    const short = renderInputBox("a\nb\nc", 5, 60, 30);
    expect(barCells(short.lines)).not.toContain("│");
    expect(barCells(short.lines)).not.toContain("█");
  });

  test("overflow paints a full-height track in the last column", () => {
    const box = renderInputBox(doc, doc.length, 60, 30);
    expect(box.lines.length).toBe(10);
    const bars = barCells(box.lines);
    expect(bars.every((c) => c === "│" || c === "█")).toBe(true);
    // The thumb is proportional: 10 of 12 lines visible -> 8 cells of thumb.
    expect(bars.filter((c) => c === "█").length).toBe(8);
  });

  test("the thumb sits where the visible window sits", () => {
    const atTop = barCells(renderInputBox(doc, 0, 60, 30).lines);
    expect(atTop.slice(0, 8).join("")).toBe("████████");
    expect(atTop.slice(8).join("")).toBe("││");
    const atEnd = barCells(renderInputBox(doc, doc.length, 60, 30).lines);
    expect(atEnd.slice(0, 2).join("")).toBe("││");
    expect(atEnd.slice(2).join("")).toBe("████████");
  });

  test("the track column costs a wrap, not a layout change", () => {
    // One long logical line: overflow detection re-wraps one column narrower,
    // every row still spans the full terminal width.
    const long = "x".repeat(57 * 11);
    const box = renderInputBox(long, long.length, 60, 30);
    expect(box.lines.length).toBe(10);
    for (const l of box.lines) expect(strip(l).length).toBe(60);
    expect(barCells(box.lines).every((c) => c === "│" || c === "█")).toBe(true);
  });

  test("row count and cursor row behave as before", () => {
    const atEnd = renderInputBox(doc, doc.length, 60, 30);
    expect(atEnd.cursorRow).toBe(9);
    expect(strip(atEnd.lines[9])).toContain("line12");
    expect(
      barCells(renderInputBox(doc, doc.length, 60, 12).lines).length,
    ).toBe(7);
  });
});
