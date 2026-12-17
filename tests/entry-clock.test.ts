import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderTranscript } from "../src/ui";

const strip = (s: string): string =>
  s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

// Fixed local time: the renderer formats in the local zone, so build t from
// local components and expect what the same Date would print.
const T = new Date(2026, 11, 16, 14, 3, 5).getTime();
const CLOCK = new Date(T).toTimeString().slice(0, 8); // "14:03:05"
const cfg = loadConfig();
const render = (entries: unknown[]): string[] =>
  renderTranscript(entries as never, 88, cfg)
    .map(strip)
    .map((l) => l.trimEnd())
    .filter((l) => l !== "");

describe("transcript entry clocks", () => {
  test("channel rows keep their plain label; the clock rides the row below", () => {
    const lines = render([
      { kind: "user", text: "hi", t: T },
      { kind: "reasoning", text: "hm", t: T },
      { kind: "assistant", text: "yo", t: T },
      { kind: "tool", text: "ran", t: T },
    ]);
    expect(lines[0]).toBe("user     \u203A hi");
    expect(lines[1]).toBe(CLOCK);
    expect(lines[2]).toBe("think    \u203A hm");
    expect(lines[3]).toBe(CLOCK);
    expect(lines[4]).toBe("cucode   \u203A yo");
    expect(lines[5]).toBe(CLOCK);
    expect(lines[6]).toBe("tool     \u203A ran");
    expect(lines[7]).toBe(CLOCK);
  });
  test("multi-line entries keep one content column beside the clock row", () => {
    const lines = render([{ kind: "assistant", text: `${"x".repeat(200)} tail`, t: T }]);
    expect(lines.length).toBeGreaterThan(2);
    expect(lines[0].indexOf("x")).toBe(11);
    expect(lines[1].startsWith(CLOCK)).toBe(true); // channel column holds the clock
    expect(lines[1].indexOf("x")).toBe(11); // chat column continues beside it
    for (let i = 2; i < lines.length; i++) expect(lines[i].startsWith(CLOCK)).toBe(false), expect(lines[i].indexOf("x")).toBe(11);
  });
  test("info and error notes stay bare", () => {
    const lines = render([
      { kind: "info", text: "note", t: T },
      { kind: "error", text: "boom", t: T },
    ]);
    expect(lines.length).toBe(2);
    for (const line of lines) expect(line).not.toContain(CLOCK);
  });
  test("unstamped (legacy) entries render exactly as before", () => {
    const lines = render([
      { kind: "user", text: "old" },
      { kind: "assistant", text: "old" },
    ]);
    expect(lines.length).toBe(2);
    for (const line of lines) expect(line).not.toContain(CLOCK);
    expect(lines[0]).toBe("user     \u203A old");
  });
  test("tool boxes stamp their header", () => {
    const lines = render([
      { kind: "tool", text: "a\nb", fileRead: true, toolName: "read_file", t: T },
    ]);
    expect(lines[0]).toContain(`read_file \u00b7 ${CLOCK} \u00b7`);
  });
});
