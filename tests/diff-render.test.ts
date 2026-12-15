import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { diffLines, splitDiffBlock } from "../src/diff";
import { renderTranscriptDetailed, type Entry } from "../src/ui";

const base = loadConfig();
const merged = { ...base, diffMode: "merged" as const };
const side = { ...base, diffMode: "side-by-side" as const };

const stripAnsi = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "");
const plain = (lines: string[]) => stripAnsi(lines.join("\n"));

const rows = diffLines("a\nb\nc\nd\ne", "a\nB\nc\nd\nE");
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
  test("diffLines emits ctx/del/add rows", () => {
    expect(rows.map((r) => r.kind)).toEqual(["ctx", "del", "add", "ctx", "ctx", "del", "add"]);
    expect(rows[1]).toEqual({ kind: "del", text: "b" });
    expect(rows[2]).toEqual({ kind: "add", text: "B" });
    expect(rows[6]).toEqual({ kind: "add", text: "E" });
  });

  test("long unchanged runs collapse to skip rows around the change", () => {
    const big = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n");
    const changed = big.replace("l20", "X");
    const out = diffLines(big, changed);
    // One skip eliding the head run, one eliding the tail run.
    expect(out.filter((r) => r.kind === "skip")).toHaveLength(2);
    // Only a few lines of context survive around the change.
    expect(out.filter((r) => r.kind === "ctx")).toHaveLength(6);
    expect(out.some((r) => r.kind === "del" && r.text === "l20")).toBe(true);
    expect(out.some((r) => r.kind === "add" && r.text === "X")).toBe(true);
  });

  test("splitDiffBlock round-trips the serialized block", () => {
    const body = rows
      .map((r) => (r.kind === "ctx" ? " " : r.kind === "del" ? "-" : r.kind === "add" ? "+" : "~") + r.text)
      .join("\n");
    const split = splitDiffBlock(`Edited f.txt (1 replacement(s), 10 bytes written)\ndiff:\n${body}`);
    expect(split?.head).toBe("Edited f.txt (1 replacement(s), 10 bytes written)");
    expect(split?.rows).toEqual(rows);
    expect(splitDiffBlock("Wrote 3 bytes to new.txt")).toBeNull();
  });
});

describe("diff rendering", () => {
  test("merged mode draws a unified column with +/- markers", () => {
    const text = plain(renderTranscriptDetailed([editEntry()], 80, merged).lines);
    expect(text).toContain("- b");
    expect(text).toContain("+ B");
    expect(text).toContain("edit_file · +2 −2");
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
