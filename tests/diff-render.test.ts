import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { diffBlock, diffLines, splitDiffBlock } from "../src/diff";
import { renderTranscriptDetailed, type Entry } from "../src/ui";

const base = loadConfig();
const merged = { ...base, diffMode: "merged" as const };
const side = { ...base, diffMode: "side-by-side" as const };

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const plain = (lines: string[]) => stripAnsi(lines.join("\n"));

const OLD = "a\nb\nc\nd\ne";
const NEW = "a\nB\nc\nd\nE";
const rows = diffLines(OLD, NEW);
const editEntry = (extra: Partial<Entry> = {}): Entry => ({
  kind: "tool",
  text: "Edited f.txt (1 replacement(s), 10 bytes written)",
  fileRead: true,
  toolName: "edit_file",
  filePath: "f.txt",
  diff: rows,
  collapsed: false,
  ...extra,
});

describe("diff engine", () => {
  test("diffLines emits ctx/del/add rows with absolute line numbers", () => {
    expect(rows.map((r) => r.kind)).toEqual(["ctx", "del", "add", "ctx", "ctx", "del", "add"]);
    expect(rows[1]).toEqual({ kind: "del", text: "b", o: 2 });
    expect(rows[2]).toEqual({ kind: "add", text: "B", n: 2 });
    expect(rows[6]).toEqual({ kind: "add", text: "E", n: 5 });
  });

  test("ctx rows after a size change carry separate old/new numbers", () => {
    const r2 = diffLines("a\nb\nc\nd\ne", "a\nB\nc\nd\ne\nf");
    expect(r2[0]).toEqual({ kind: "ctx", text: "a", o: 1, n: 1 });
    expect(r2[1]).toEqual({ kind: "del", text: "b", o: 2 });
    expect(r2[2]).toEqual({ kind: "add", text: "B", n: 2 });
    const tailAdd = r2[r2.length - 1];
    expect(tailAdd).toEqual({ kind: "add", text: "f", n: 6 });
  });

  test("long unchanged runs collapse to numbered skip rows", () => {
    const big = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n");
    const changed = big.replace("l20", "X");
    const out = diffLines(big, changed);
    const skips = out.filter((r) => r.kind === "skip");
    expect(skips).toHaveLength(2);
    // Skip rows know where they sit and how much they swallowed.
    expect(skips[0].o).toBe(1);
    expect(skips[0].count).toBe(17);
    expect(out.filter((r) => r.kind === "ctx")).toHaveLength(6);
    expect(out.some((r) => r.kind === "del" && r.text === "l20" && r.o === 21)).toBe(true);
    expect(out.some((r) => r.kind === "add" && r.text === "X" && r.n === 21)).toBe(true);
  });

  test("diffBlock round-trips through splitDiffBlock with numbers intact", () => {
    const split = splitDiffBlock(
      `Edited f.txt (1 replacement(s), 10 bytes written)${diffBlock(OLD, NEW)}`,
    );
    expect(split?.head).toBe("Edited f.txt (1 replacement(s), 10 bytes written)");
    expect(split?.rows).toEqual(rows);
    expect(splitDiffBlock("Wrote 3 bytes to new.txt")).toBeNull();
  });

  test("legacy unnumbered blocks still parse", () => {
    const legacy = splitDiffBlock("Edited old.txt\ndiff:\n ctx line\n-gone\n+new\n~");
    expect(legacy?.rows).toEqual([
      { kind: "ctx", text: "ctx line" },
      { kind: "del", text: "gone" },
      { kind: "add", text: "new" },
      { kind: "skip", text: "" },
    ]);
  });
});

describe("diff rendering", () => {
  test("merged mode draws a unified column with +/- markers", () => {
    const text = plain(renderTranscriptDetailed([editEntry()], 80, merged).lines);
    expect(text).toContain("- b");
    expect(text).toContain("+ B");
    expect(text).toContain("edit_file · +2 −2");
  });

  test("merged mode prefixes every row with its line number", () => {
    const text = plain(renderTranscriptDetailed([editEntry()], 80, merged).lines);
    expect(text).toContain("2 - b"); // deletions number the old file
    expect(text).toContain("2 + B"); // additions number the new file
    expect(text).toContain("5 + E");
  });

  test("side-by-side mode splits old and new around a divider", () => {
    const { lines } = renderTranscriptDetailed([editEntry()], 80, side);
    const text = plain(lines);
    expect(text).toContain("│");
    // The b/B change pairs old left, new right on one row.
    const row = stripAnsi(lines.find((l) => l.includes("▍") && l.includes("b") && l.includes("B")) ?? "");
    expect(row.length).toBeGreaterThan(0);
    expect(row.indexOf("b")).toBeLessThan(row.indexOf("B"));
    // Every band line fills the transcript width exactly.
    for (const line of lines.filter((l) => l.includes("▍"))) {
      expect(stripAnsi(line).length).toBe(80);
    }
  });

  test("side-by-side mode numbers both panes around the divider", () => {
    const { lines } = renderTranscriptDetailed([editEntry()], 80, side);
    const row = stripAnsi(
      lines.find((l) => l.includes("▍") && l.includes("b") && l.includes("B")) ?? "",
    );
    expect(row).toContain("2 b"); // old-file number leads the left pane
    expect(row).toContain("│2 B"); // new-file number follows the divider
  });

  test("collapsed diff boxes advertise the hidden rows", () => {
    const big = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n");
    const entry = editEntry({
      diff: diffLines(big, big.replace("l20", "X")),
      collapsed: true,
    });
    const { lines, regions } = renderTranscriptDetailed([entry], 80, merged);
    const text = plain(lines);
    expect(text).toContain("LMB expand");
    expect(text).not.toContain("l39"); // the tail run stays hidden
    expect(regions.filter((r) => r.entryIndex === 0).length).toBeGreaterThan(0);
  });
});
