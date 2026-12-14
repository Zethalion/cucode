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

const plain = (lines: string[]) => lines.join("\n").replace(/\x1b\[[0-9;]*m/g, "");

describe("tool box expand hint", () => {
  test("a fully visible box shows no expand hint and is not clickable", () => {
    const { lines, regions } = renderTranscriptDetailed(
      [box("one\ntwo\nthree")],
      80,
      config,
    );
    const text = plain(lines);
    expect(text).not.toContain("LMB expand");
    expect(text).toContain("└");
    expect(regions.filter((r) => r.entryIndex === 0)).toHaveLength(0);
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
