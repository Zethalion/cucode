import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderTranscriptDetailed, type Entry } from "../src/ui";

const config = loadConfig();

const box = (text: string, extra: Partial<Entry> = {}): Entry => ({
  kind: "tool",
  text,
  fileRead: true,
  toolName: "read_file",
  collapsed: true,
  ...extra,
});

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const plain = (lines: string[]) => stripAnsi(lines.join("\n"));

describe("tool box expand hint", () => {
  test("a fully visible box shows no expand hint and is not clickable", () => {
    const { lines, regions } = renderTranscriptDetailed(
      [box("one\ntwo\nthree")],
      80,
      config,
    );
    const text = plain(lines);
    expect(text).not.toContain("LMB expand");
    // Text boxes are a dark blue band now: no lined border anywhere.
    expect(text).not.toContain("└");
    expect(text).not.toContain("│");
    expect(lines.join("\n")).toContain("\x1b[48;5;17m");
    expect(regions.filter((r) => r.entryIndex === 0)).toHaveLength(0);
  });

  test("every band line carries the background start-to-end", () => {
    const { lines } = renderTranscriptDetailed([box("one\ntwo\nthree")], 80, config);
    const band = lines.filter((l) => l.includes("48;5;17"));
    expect(band.length).toBe(4); // header + 3 content lines, no hint
    for (const line of band) {
      expect(line.startsWith("\x1b[48;5;17m")).toBe(true);
      expect(line.endsWith("\x1b[0m")).toBe(true);
      // Padded to the transcript width (80 cells between the edges).
      expect(stripAnsi(line).length).toBe(80);
    }
  });

  test("image boxes keep the lined border (graphics excluded)", () => {
    const { lines } = renderTranscriptDetailed(
      [box("", { imagePath: "diagram.png" })],
      80,
      config,
    );
    const text = plain(lines);
    expect(text).toContain("┌");
    expect(text).toContain("image · diagram.png");
    expect(lines.join("\n")).not.toContain("\x1b[48;5;17m");
  });

  test("hidden lines still show the count and a click region", () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `l${i}`).join("\n");
    const { lines, regions } = renderTranscriptDetailed([box(twelve)], 80, config);
    expect(plain(lines)).toContain("LMB expand · 4 more");
    expect(regions.filter((r) => r.entryIndex === 0)).toHaveLength(1);
  });

  test("a wide clipped line keeps the hint even with no hidden lines", () => {
    const wide = "short\n" + "w".repeat(200);
    const { lines, regions } = renderTranscriptDetailed([box(wide)], 80, config);
    expect(plain(lines)).toContain("LMB expand");
    expect(regions.filter((r) => r.entryIndex === 0)).toHaveLength(1);
  });

  test("an expanded box always offers the collapse click", () => {
    const { lines, regions } = renderTranscriptDetailed(
      [box("one\ntwo", { collapsed: false })],
      80,
      config,
    );
    expect(plain(lines)).toContain("LMB collapse");
    expect(regions.filter((r) => r.entryIndex === 0)).toHaveLength(1);
  });
});
