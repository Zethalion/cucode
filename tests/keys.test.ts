import { describe, expect, test } from "bun:test";
import { decodeKeys, endsInPartialEscape } from "../src/keys";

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

describe("decodeKeys CSI-u (kitty keyboard protocol)", () => {
  test("Shift+Enter disambiguates from plain Enter", () => {
    // Without the protocol both keys arrive as bare CR; with the
    // disambiguate flag pushed, Shift+Enter is CSI 13;2u.
    expect(decodeKeys("\x1b[13;2u")).toEqual([{ kind: "shift-enter" }]);
    expect(decodeKeys("\x1b[13u")).toEqual([{ kind: "enter" }]);
  });

  test("unmodified Enter as CSI 13u still submits", () => {
    expect(decodeKeys("\x1b[13u")).toEqual([{ kind: "enter" }]);
  });

  test("Escape arrives as CSI 27u under disambiguation", () => {
    expect(decodeKeys("\x1b[27u")).toEqual([{ kind: "esc" }]);
  });

  test("other modified keys keep their meaning", () => {
    expect(decodeKeys("\x1b[9;5u")).toEqual([{ kind: "tab" }]);
    expect(decodeKeys("\x1b[127;2u")).toEqual([{ kind: "backspace" }]);
    expect(decodeKeys("\x1b[3;5u")).toEqual([{ kind: "delete" }]);
  });

  test("event flags after a colon do not hide the modifier", () => {
    expect(decodeKeys("\x1b[13;2:3u")).toEqual([{ kind: "shift-enter" }]);
  });

  test("bound control chords survive disambiguation", () => {
    // With the flag pushed the terminal stops sending raw ^C/^D/^R bytes
    // and reports the letter codepoints with the ctrl bit instead.
    expect(decodeKeys("\x1b[99;5u")).toEqual([{ kind: "ctrl-c" }]);
    expect(decodeKeys("\x1b[100;5u")).toEqual([{ kind: "ctrl-d" }]);
    expect(decodeKeys("\x1b[114;5u")).toEqual([{ kind: "ctrl-r" }]);
    // Plain letters stay plain: 'c' with no ctrl bit is not ctrl-c.
    expect(decodeKeys("\x1b[99;2u")).toEqual([]);
  });

  test("unknown CSI-u codes are consumed, never typed as text", () => {
    expect(decodeKeys("\x1b[57420;3u")).toEqual([]);
    expect(decodeKeys("a\x1b[57420u" + "b")).toEqual([
      { kind: "char", ch: "a" },
      { kind: "char", ch: "b" },
    ]);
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

test("Ctrl-V decodes in raw and CSI-u forms", () => {
  expect(decodeKeys("\x16")).toEqual([{ kind: "ctrl-v" }]);
  expect(decodeKeys("\x1b[118;5u")).toEqual([{ kind: "ctrl-v" }]);
});

test("bare control bytes: CR submits, LF is the newline, CRLF is one Enter", () => {
  expect(decodeKeys("\r")).toEqual([{ kind: "enter" }]);
  expect(decodeKeys("\n")).toEqual([{ kind: "shift-enter" }]);
  // Windows consoles deliver Enter as CR,LF: one submit, no stray newline.
  expect(decodeKeys("\r\n")).toEqual([{ kind: "enter" }]);
  expect(decodeKeys("a\r\nb")).toEqual([
    { kind: "char", ch: "a" },
    { kind: "enter" },
    { kind: "char", ch: "b" },
  ]);
});

describe("endsInPartialEscape", () => {
  test("a chunk ending mid-escape is held", () => {
    expect(endsInPartialEscape("\x1b")).toBe("\x1b");
    expect(endsInPartialEscape("\x1b[")).toBe("\x1b[");
    expect(endsInPartialEscape("\x1b[1;5")).toBe("\x1b[1;5");
    expect(endsInPartialEscape("a\x1b[C\x1b[")).toBe("\x1b[");
    expect(endsInPartialEscape("\x1bO")).toBe("\x1bO");
  });
  test("complete sequences and plain text are not held", () => {
    expect(endsInPartialEscape("")).toBeNull();
    expect(endsInPartialEscape("abc")).toBeNull();
    expect(endsInPartialEscape("\x1b[C")).toBeNull();
    expect(endsInPartialEscape("\x1b[1;5H")).toBeNull();
    expect(endsInPartialEscape("\x1b[200~pasted")).toBeNull();
    expect(endsInPartialEscape("a\r")).toBeNull();
  });
  test("a held tail plus its continuation decodes as one key", () => {
    const chunk1 = "\x1b[?1;2c\x1b["; // a reply, then a Down cut in half
    const held = endsInPartialEscape(chunk1);
    expect(held).toBe("\x1b[");
    // The head decodes on its own; the held tail joins the next chunk as one key.
    expect(decodeKeys(chunk1.slice(0, chunk1.length - held!.length))).toEqual([]);
    expect(decodeKeys(held! + "B")).toEqual([{ kind: "down" }]);
  });
});
