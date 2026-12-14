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
