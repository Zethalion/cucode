import { describe, expect, test } from "bun:test";
import { jumpHistory } from "../src/jump";
import { renderJumpPopup, type Entry, type JumpPopupState } from "../src/ui";

const strip = (s: string): string => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("jumpHistory", () => {
  test("collects visible user messages with their source indexes and clocks", () => {
    const entries: Entry[] = [
      { kind: "user", text: "first", t: 1_700_000_000_000 },
      { kind: "assistant", text: "reply" },
      { kind: "user", text: "" },
      { kind: "user", text: "hidden", hidden: true },
      { kind: "tool", text: "injected note" },
      { kind: "user", text: "second", t: 1_700_000_001_000 },
    ];
    expect(jumpHistory(entries)).toEqual([
      { entryIndex: 0, prompt: "first", time: 1_700_000_000_000 },
      { entryIndex: 5, prompt: "second", time: 1_700_000_001_000 },
    ]);
  });

  test("returns no targets for a fresh conversation", () => {
    expect(jumpHistory([{ kind: "assistant", text: "reply" }])).toEqual([]);
  });
});

describe("renderJumpPopup", () => {
  test("uses a jump title and exposes clickable message rows", () => {
    const popup: JumpPopupState = {
      index: 1,
      items: [
        { entryIndex: 0, turn: 1, time: "12:00:00", preview: "first prompt" },
        { entryIndex: 4, turn: 2, time: "12:01:00", preview: "second prompt" },
      ],
    };
    const { lines, regions } = renderJumpPopup(popup, 80, 20);
    const plain = lines.map(strip);
    expect(plain.some((line) => line.includes("jump to message (2)"))).toBe(true);
    expect(plain.some((line) => line.includes("second prompt"))).toBe(true);
    expect(regions.map((region) => region.index)).toEqual([0, 1]);
  });
});
