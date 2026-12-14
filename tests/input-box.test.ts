import { describe, expect, test } from "bun:test";
import { renderInputBox } from "../src/ui";

const doc = Array.from({ length: 12 }, (_, i) => `line${String(i + 1).padStart(2, "0")}`).join("\n");

describe("input box growth and scrolling", () => {
  test("grows one row per newline, up to ten", () => {
    expect(renderInputBox("solo", 4, 60, 30).lines.length).toBe(1);
    expect(renderInputBox("a\nb\nc", 5, 60, 30).lines.length).toBe(3);
    const ten = Array.from({ length: 10 }, (_, i) => `l${i}`).join("\n");
    expect(renderInputBox(ten, 10, 60, 30).lines.length).toBe(10);
  });

  test("past ten lines the box caps and scrolls with the cursor", () => {
    // Cursor at the end: the newest line is visible, the oldest scrolled out.
    const atEnd = renderInputBox(doc, doc.length, 60, 30);
    expect(atEnd.lines.length).toBe(10);
    const text = atEnd.lines.join("\n");
    expect(text).toContain("line12");
    expect(text).not.toContain("line01");
    expect(atEnd.cursorRow).toBe(9);
    // Cursor back at the top: the window follows it there.
    const atTop = renderInputBox(doc, 0, 60, 30);
    const topText = atTop.lines.join("\n");
    expect(topText).toContain("line01");
    expect(topText).not.toContain("line12");
    expect(atTop.cursorRow).toBe(0);
  });

  test("wrapped lines count as rows too", () => {
    // 60 cols minus the "❯ " prefix: 58 text columns per visual row.
    const long = "x".repeat(58 * 3);
    expect(renderInputBox(long, long.length, 60, 30).lines.length).toBe(3);
  });

  test("small terminals cap the box below ten rows", () => {
    // rows - 5 leaves room for header, status, help and a transcript sliver.
    expect(renderInputBox(doc, doc.length, 60, 12).lines.length).toBe(7);
  });
});
