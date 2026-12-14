import { describe, expect, test } from "bun:test";
import { decodeKeys } from "../src/keys";
import { renderInputBox } from "../src/ui";

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("home/end keys", () => {
  test("plain home/end decode without ctrl", () => {
    expect(decodeKeys("\x1b[H")).toEqual([{ kind: "home" }]);
    expect(decodeKeys("\x1b[F")).toEqual([{ kind: "end" }]);
    expect(decodeKeys("\x1b[1~")).toEqual([{ kind: "home" }]);
    expect(decodeKeys("\x1b[4~")).toEqual([{ kind: "end" }]);
  });

  test("ctrl home/end decode as the scroll variants", () => {
    // Windows Terminal style:
    expect(decodeKeys("\x1b[1;5H")).toEqual([{ kind: "ctrl-home" }]);
    expect(decodeKeys("\x1b[1;5F")).toEqual([{ kind: "ctrl-end" }]);
    // xterm style:
    expect(decodeKeys("\x1b[1;5~")).toEqual([{ kind: "ctrl-home" }]);
    expect(decodeKeys("\x1b[4;5~")).toEqual([{ kind: "ctrl-end" }]);
  });
});

describe("insert key", () => {
  test("CSI 2~ decodes as insert", () => {
    expect(decodeKeys("\x1b[2~")).toEqual([{ kind: "insert" }]);
  });

  test("modified insert (e.g. shift) still decodes", () => {
    expect(decodeKeys("\x1b[2;2~")).toEqual([{ kind: "insert" }]);
  });
});

describe("overwrite cursor block", () => {
  test("insert mode leaves the line untouched", () => {
    const box = renderInputBox("hello", 2, 60, 12);
    expect(strip(box.lines[0]).trimEnd()).toBe("❯ hello");
  });

  test("mid-line cursor paints a ▒ over the character being replaced", () => {
    const box = renderInputBox("hello", 1, 60, 12, "❯ ", true);
    // cursor between h and e: the "e" cell becomes the checkerboard block.
    expect(strip(box.lines[0]).trimEnd()).toBe("❯ h▒llo");
    expect(box.lines[0]).toContain("\x1b[97m▒"); // bright white marker
  });

  test("end-of-line cursor paints the block on the padding cell", () => {
    const box = renderInputBox("hello", 5, 60, 12, "❯ ", true);
    expect(strip(box.lines[0]).trimEnd()).toBe("❯ hello▒");
  });

  test("wide character under the cursor gets a full-width block", () => {
    const box = renderInputBox("a漢b", 1, 60, 12, "❯ ", true);
    expect(strip(box.lines[0]).trimEnd()).toBe("❯ a▒▒b");
  });

  test("marker never exceeds the terminal width", () => {
    const box = renderInputBox("x".repeat(58), 58, 60, 12, "❯ ", true);
    for (const line of box.lines) expect(displayWidthOf(strip(line))).toBeLessThanOrEqual(60);
  });
});

function displayWidthOf(s: string): number {
  // Narrow helper: the test strings are ASCII, so plain length suffices.
  return s.length;
}
