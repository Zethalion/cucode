import { describe, expect, test } from "bun:test";
import { decodeKeys } from "../src/keys";

describe("decodeKeys modifiers", () => {
  test("plain up stays up", () => {
    expect(decodeKeys("\x1b[A")).toEqual([{ kind: "up" }]);
  });

  test("shift+up decodes as shift-up (xterm CSI 1;2A)", () => {
    expect(decodeKeys("\x1b[1;2A")).toEqual([{ kind: "shift-up" }]);
  });

  test("application cursor mode shift+up (SS3-style ESC O A) stays up", () => {
    // Terminals report modifiers only in CSI form; the SS3 form has no
    // modifier parameter, so it must not be mistaken for shift-up.
    expect(decodeKeys("\x1bOA")).toEqual([{ kind: "up" }]);
  });

  test("ctrl+up is not shift-up", () => {
    expect(decodeKeys("\x1b[1;5A")).toEqual([{ kind: "up" }]);
  });

  test("shift+down/right keep their base kind", () => {
    expect(decodeKeys("\x1b[1;2B")).toEqual([{ kind: "down" }]);
    expect(decodeKeys("\x1b[1;2C")).toEqual([{ kind: "right" }]);
  });
});

describe("decodeKeys bracketed paste", () => {
  test("a complete paste decodes as one literal key", () => {
    expect(decodeKeys("\x1b[200~line1\r\nline2\x1b[201~")).toEqual([
      { kind: "paste", text: "line1\r\nline2" },
    ]);
  });

  test("keys around the paste keep their meaning", () => {
    expect(decodeKeys("a\x1b[200~x\x1b[201~\x1b[A")).toEqual([
      { kind: "char", ch: "a" },
      { kind: "paste", text: "x" },
      { kind: "up" },
    ]);
  });

  test("an unterminated paste marker is not swallowed as a paste", () => {
    // main.ts buffers the tail and re-feeds it with the next chunk; decodeKeys
    // alone must not turn the dangling marker into a paste key.
    const keys = decodeKeys("\x1b[200~abc");
    expect(keys.some((k) => k.kind === "paste")).toBe(false);
  });
});
