import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderTranscript, speakerLabelWithClock } from "../src/ui";

const strip = (s: string): string =>
  s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

// Fixed local time: the renderer formats in the local zone, so build t from
// local components and expect what the same Date would print.
const T = new Date(2026, 11, 16, 14, 3, 5).getTime();
const CLOCK = new Date(T).toTimeString().slice(0, 8); // "14:03:05"
const cfg = loadConfig();
const render = (entries: unknown[]): string[] =>
  renderTranscript(entries as never, 88, cfg).map(strip).filter((l) => l !== "");

describe("transcript entry clocks", () => {
  test("the four conversation kinds stamp hh:mm:ss right of the name", () => {
    const lines = render([
      { kind: "user", text: "hi", t: T },
      { kind: "reasoning", text: "hm", t: T },
      { kind: "assistant", text: "yo", t: T },
      { kind: "tool", text: "ran", t: T },
    ]);
    for (const line of lines) expect(line).toContain(CLOCK);
    expect(lines[0]).toMatch(/^user {4}14:03:05 › hi$/);
    expect(lines[1]).toMatch(/^think {3}14:03:05 › hm$/);
    expect(lines[2]).toMatch(/^cucode {2}14:03:05 › yo$/);
    expect(lines[3]).toMatch(/^tool {4}14:03:05 › ran$/);
  });
  test("info and error notes stay bare", () => {
    const lines = render([
      { kind: "info", text: "note", t: T },
      { kind: "error", text: "boom", t: T },
    ]);
    for (const line of lines) expect(line).not.toContain(CLOCK);
  });
  test("unstamped (legacy) entries render exactly as before", () => {
    const lines = render([
      { kind: "user", text: "old" },
      { kind: "assistant", text: "old" },
    ]);
    for (const line of lines) expect(line).not.toContain(CLOCK);
    expect(lines[0]).toMatch(/^user {5}› old$/);
  });
  test("continuation lines indent to the stamped content column", () => {
    const lines = render([{ kind: "assistant", text: `${"x".repeat(120)} tail`, t: T }]);
    expect(lines.length).toBeGreaterThan(1);
    const first = lines[0].indexOf("x");
    const cont = lines[1].match(/^ +/)![0].length;
    expect(first).toBe(cont); // both blocks share one content column
  });
  test("tool boxes stamp their header", () => {
    const lines = render([
      { kind: "tool", text: "a\nb", fileRead: true, toolName: "read_file", t: T },
    ]);
    expect(lines[0]).toContain(`read_file \u00b7 ${CLOCK} \u00b7`);
  });
  test("speakerLabelWithClock splices between name and marker", () => {
    expect(speakerLabelWithClock("user     \u203a ", CLOCK)).toBe("user    14:03:05 \u203a ");
  });
});
