import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { collapsedBoxScrollMax, renderTranscriptDetailed, type Entry } from "../src/ui";
import { normalizeEntry } from "../src/session";

// A test fixture: pin the default so a developer's saved global config cannot
// leak into these rendering contracts.
const config = { ...loadConfig(), showMemoryOps: false };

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

  test("every band line carries the accent bar and background start-to-end", () => {
    const { lines } = renderTranscriptDetailed([box("one\ntwo\nthree")], 80, config);
    const band = lines.filter((l) => l.includes("48;5;17"));
    expect(band.length).toBe(4); // header + 3 content lines, no hint
    for (const line of band) {
      // read_file → green left half block, then the navy band.
      expect(line.startsWith("\x1b[92m▍\x1b[39m\x1b[48;5;17m")).toBe(true);
      expect(line.endsWith("\x1b[0m")).toBe(true);
      // Accent + padding + content fill the transcript width exactly.
      expect(stripAnsi(line).length).toBe(80);
    }
  });

  test("accent color follows the task family", () => {
    const render = (toolName: string) =>
      renderTranscriptDetailed([box("x", { toolName })], 80, config).lines.join("\n");
    expect(render("read_file")).toContain("\x1b[92m▍"); // green: reads
    expect(render("grep")).toContain("\x1b[92m▍");
    expect(render("write_file")).toContain("\x1b[91m▍"); // red: writes
    expect(render("edit_file")).toContain("\x1b[91m▍");
    expect(render("shell")).toContain("\x1b[93m▍"); // yellow: shell
    expect(render("compaction")).toContain("\x1b[96m▍"); // cyan: compaction box
    expect(render("mystery")).toContain("\x1b[90m▍"); // dim: unknown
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

  test("clipped content keeps a trailing ellipsis inside the box width", () => {
    const wide = "w".repeat(200);
    const { lines } = renderTranscriptDetailed([box(wide)], 80, config);
    const row = lines.find((l) => l.includes("48;5;17") && !l.includes("read_file")) ?? "";
    expect(stripAnsi(row)).toContain("…");
    expect(stripAnsi(row).length).toBe(80);
  });

  test("finished overflowing collapsed output stays capped at ten rows without inner scroll", () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `l${i}`).join("\n");
    const { lines } = renderTranscriptDetailed([box(twelve)], 80, config);
    const band = lines.filter((l) => l.includes("48;5;17"));
    // Header + eight content rows + footer hint: ten rows high, never more.
    expect(band.length).toBe(10);
    expect(lines.filter((l) => l.trim() !== "").length).toBeLessThanOrEqual(10);
    const text = plain(lines);
    // Finished boxes leave the wheel to the transcript: no scroll hint or bar.
    expect(text).not.toContain("wheel scroll");
    expect(text).toContain("LMB expand · 4 more");
    expect(text).toContain("l0");
    expect(text).not.toContain("l8");
    expect(lines.join("\n")).not.toContain("█");
  });

  test("streaming collapsed output is a scrolling subwindow capped at ten rows", () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `l${i}`).join("\n");
    const { lines } = renderTranscriptDetailed([box(twelve, { streaming: true })], 80, config);
    const band = lines.filter((l) => l.includes("48;5;17"));
    expect(band.length).toBe(10);
    const text = plain(lines);
    expect(text).toContain("wheel scroll");
    expect(text).toContain("LMB expand · 4 more");
    // Streaming boxes auto-follow the newest rows.
    expect(text).toContain("l4");
    expect(text).toContain("l11");
    expect(text).not.toContain("l0");
    // Content rows carry the inline scrollbar column.
    expect(lines.join("\n")).toContain("█");
    expect(lines.join("\n")).toContain("│");
  });

  test("boxScroll moves a streaming box window without changing its height", () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `l${i}`).join("\n");
    const entry = box(twelve, { streaming: true });
    entry.boxScroll = 4;
    const { lines } = renderTranscriptDetailed([entry], 80, config);
    expect(lines.filter((l) => l.includes("48;5;17")).length).toBe(10);
    const text = plain(lines);
    expect(text).toContain("l4");
    expect(text).toContain("l11");
    expect(text).not.toContain("l0");
    expect(lines.join("\n")).toContain("█");
    expect(lines.join("\n")).toContain("│");
  });

  test("a finished box ignores boxScroll and keeps showing its first rows", () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    const entry = box(twenty);
    entry.boxScroll = 10;
    const text = plain(renderTranscriptDetailed([entry], 80, config).lines);
    expect(text).toContain("l0");
    expect(text).not.toContain("l10");
    expect(text).not.toContain("l19");
  });

  test("wheel scroll range exists only for a streaming box", () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    expect(collapsedBoxScrollMax(box(twenty, { streaming: true }), 80, config)).toBe(12);
    expect(collapsedBoxScrollMax(box(twenty), 80, config)).toBe(0);
  });

  test("background shell notice renders as a capped collapsed shell box", () => {
    const notice =
      "[shell 41 finished: bun test]\nexit 0\n" +
      Array.from({ length: 12 }, (_, i) => `(pass) sample ${i}`).join("\n");
    const entry = box(notice, { toolName: "shell" });
    const { lines, regions } = renderTranscriptDetailed([entry], 80, config);
    expect(lines.filter((l) => l.includes("48;5;17")).length).toBe(10);
    const text = plain(lines);
    expect(text).toContain("shell ·");
    expect(text).toContain("LMB expand · 6 more");
    expect(text).not.toContain("wheel scroll");
    expect(text).toContain("(pass) sample 0");
    expect(text).not.toContain("(pass) sample 8");
    expect(regions.filter((r) => r.entryIndex === 0)).toHaveLength(1);
  });

  test("restored plain shell tool notices normalize to collapsed boxes", () => {
    const restored: Entry = {
      kind: "tool",
      text: "[shell 41 finished: bun test]\nexit 0\n" +
        Array.from({ length: 12 }, (_, i) => `(pass) sample ${i}`).join("\n"),
    };
    const normalized = normalizeEntry(restored);
    expect(normalized.fileRead).toBe(true);
    expect(normalized.collapsed).toBe(true);
    expect(normalized.toolName).toBe("shell");
    expect(plain(renderTranscriptDetailed([normalized], 80, config).lines)).toContain(
      "LMB expand · 6 more",
    );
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

  test("expanded output is uncapped and wraps instead of scrolling", () => {
    const thirty = Array.from({ length: 30 }, (_, i) => `e${i}`).join("\n");
    const { lines } = renderTranscriptDetailed([box(thirty, { collapsed: false })], 80, config);
    const text = plain(lines);
    expect(lines.length).toBeGreaterThan(10);
    expect(text).toContain("e29");
    expect(text).toContain("LMB collapse");
    expect(text).not.toContain("wheel scroll");
  });

  test("memory operations stay hidden by default", () => {
    const call = box('remember({"content":"x","kind":"fact"})', {
      toolName: "remember",
      memoryOp: true,
    });
    const result = box("Saved memory #1", { toolName: "remember", memoryOp: true });
    const { lines, regions } = renderTranscriptDetailed([call, result], 80, config);
    expect(plain(lines)).not.toContain("remember");
    expect(plain(lines)).not.toContain("Saved memory");
    expect(regions).toHaveLength(0);
  });

  test("memory operations show when config.showMemoryOps is on", () => {
    const shown = { ...config, showMemoryOps: true };
    const call = box('remember({"content":"x","kind":"fact"})', {
      toolName: "remember",
      memoryOp: true,
    });
    const result = box(
      "Saved memory #1\n" + Array.from({ length: 10 }, (_, i) => `detail ${i}`).join("\n"),
      { toolName: "remember", memoryOp: true },
    );
    const { lines, regions } = renderTranscriptDetailed([call, result], 80, shown);
    const text = plain(lines);
    expect(text).toContain("remember");
    expect(text).toContain("Saved memory #1");
    expect(text).toContain("LMB expand");
    expect(regions.filter((r) => r.entryIndex === 1)).toHaveLength(1);
  });

  test("old hidden memory entries normalize so the switch can reveal them", () => {
    const old: Entry = {
      kind: "tool",
      text: "Saved memory #1",
      toolName: "remember",
      fileRead: true,
      collapsed: true,
      hidden: true,
    };
    const normalized = normalizeEntry(old);
    expect(normalized.hidden).toBeUndefined();
    expect(normalized.memoryOp).toBe(true);
    const shown = { ...config, showMemoryOps: true };
    expect(plain(renderTranscriptDetailed([normalized], 80, shown).lines)).toContain(
      "Saved memory #1",
    );
  });
});
