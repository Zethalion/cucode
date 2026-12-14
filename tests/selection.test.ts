import { describe, expect, test } from "bun:test";
import { applySelection, extractSelectedText } from "../src/ui";

// In-app selection: the rectangle is in 1-based screen coordinates over the
// rendered (ANSI-styled) rows. Extraction must count display columns, not
// escape bytes, and highlighting must survive mid-line color resets.
describe("extractSelectedText", () => {
  const lines = ["hello world", "second line", "third"];

  test("multi-row rectangle spans to row edges and joins with newlines", () => {
    const text = extractSelectedText(
      lines,
      { anchor: { x: 3, y: 1 }, head: { x: 7, y: 2 } },
      20,
    );
    expect(text).toBe("llo world\nsecond");
  });

  test("upward/leftward drags normalize to the same rectangle", () => {
    const down = extractSelectedText(
      lines,
      { anchor: { x: 3, y: 1 }, head: { x: 7, y: 2 } },
      20,
    );
    const up = extractSelectedText(
      lines,
      { anchor: { x: 7, y: 2 }, head: { x: 3, y: 1 } },
      20,
    );
    expect(up).toBe(down);
  });

  test("single-row span clips to the column range", () => {
    expect(
      extractSelectedText(lines, { anchor: { x: 1, y: 1 }, head: { x: 5, y: 1 } }, 20),
    ).toBe("hello");
  });

  test("ANSI escapes are stripped and columns count visible text only", () => {
    const styled = ["\x1b[33mfoo bar\x1b[0m baz"];
    expect(
      extractSelectedText(styled, { anchor: { x: 1, y: 1 }, head: { x: 7, y: 1 } }, 20),
    ).toBe("foo bar");
  });

  test("rows beyond the screen are skipped", () => {
    expect(
      extractSelectedText(lines, { anchor: { x: 1, y: 3 }, head: { x: 5, y: 9 } }, 20),
    ).toBe("third");
  });
});

describe("applySelection", () => {
  test("wraps the span in inverse video without changing visible text", () => {
    const out = applySelection(
      ["hello world"],
      { anchor: { x: 3, y: 1 }, head: { x: 7, y: 1 } },
      20,
    )[0];
    expect(out).toContain("\x1b[7m");
    expect(out).toContain("\x1b[27m");
    expect(out.replace(/\x1b\[[0-9;]*m/g, "")).toBe("hello world");
  });

  test("re-asserts inverse after a mid-line reset", () => {
    const out = applySelection(
      ["ab\x1b[0mcd"],
      { anchor: { x: 1, y: 1 }, head: { x: 4, y: 1 } },
      10,
    )[0];
    expect(out).toContain("\x1b[0m\x1b[7m");
  });

  test("rows outside the rectangle are untouched", () => {
    const out = applySelection(
      ["one", "two", "three"],
      { anchor: { x: 1, y: 1 }, head: { x: 2, y: 1 } },
      10,
    );
    expect(out[1]).toBe("two");
    expect(out[2]).toBe("three");
  });

  test("original array is not mutated", () => {
    const lines = ["hello"];
    applySelection(lines, { anchor: { x: 1, y: 1 }, head: { x: 2, y: 1 } }, 10);
    expect(lines[0]).toBe("hello");
  });
});
