import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Paths are resolved when the memory module first opens the store, so the throwaway
// database has to be in the environment before the import.
const sandbox = mkdtempSync(join(tmpdir(), "cucode-memory-"));
process.env.CUCODE_MEMORY_DB = join(sandbox, "memory.db");
process.env.CUCODE_MEMORY_MD = join(sandbox, "MEMORY.md");

const memory = await import("../src/memory");

describe("cross-session memory store", () => {
  test("starts empty and injects nothing", () => {
    expect(memory.countMemories()).toBe(0);
    expect(memory.listMemories()).toEqual([]);
    expect(memory.renderMemoryBlock(4000)).toBe("");
  });

  test("add stores a memory and regenerates the snapshot", () => {
    const saved = memory.addMemory({
      content: "The provider on 127.0.0.1:8080 must never be restarted.",
      kind: "fact",
      title: "provider",
      tags: "Env,Provider",
      source: "unit-test",
    });

    expect(saved.id).toBe(1);
    expect(saved.kind).toBe("fact");
    expect(saved.title).toBe("provider");
    expect(saved.tags).toBe("env,provider");
    expect(saved.source).toBe("unit-test");
    expect(saved.pinned).toBe(0);

    const md = readFileSync(memory.MEMORY_MD_PATH, "utf8");
    expect(md).toContain("GENERATED");
    expect(md).toContain("## #1 [fact]");
    expect(md).toContain("must never be restarted");
  });

  test("rejects empty content and unknown kinds", () => {
    expect(() => memory.addMemory({ content: "   " })).toThrow(/empty/);
    expect(() => memory.addMemory({ content: "x", kind: "gossip" })).toThrow(/bad kind/);
    expect(memory.countMemories()).toBe(1);
  });

  test("pinned memories come first", () => {
    memory.addMemory({ content: "Second entry", kind: "note" });
    const pinned = memory.addMemory({ content: "Always first", kind: "preference", pin: true });
    const order = memory.listMemories().map((row) => row.id);
    expect(order[0]).toBe(pinned.id);

    const block = memory.renderMemoryBlock(4000);
    expect(block.indexOf("Always first")).toBeLessThan(block.indexOf("Second entry"));
    expect(block).toContain("pinned");
  });

  test("duplicate content merges into the existing row", () => {
    const before = memory.countMemories();
    const first = memory.addMemory({ content: "Say it once", kind: "note" });
    const again = memory.addMemory({ content: "  say it ONCE  ", kind: "note", pin: true });
    expect(again.id).toBe(first.id);
    expect(memory.countMemories()).toBe(before + 1);
    expect(memory.getMemory(first.id)?.pinned).toBe(1);

    // Rendering also dedupes legacy duplicates already in the store: feed
    // the same rows twice and the text must appear exactly once.
    const rows = memory.listMemories();
    const block = memory.renderMemoryBlock(4000, [...rows, ...rows]);
    expect(block.split("Say it once").length - 1).toBe(1);
  });

  test("search is case-insensitive and covers tags and kinds", () => {
    expect(memory.searchMemories("PROVIDER").length).toBe(1);
    expect(memory.searchMemories("env").length).toBe(1);
    expect(memory.searchMemories("preference").length).toBe(1);
    expect(memory.searchMemories("nothing like this").length).toBe(0);
    expect(memory.searchMemories("", "preference").length).toBe(1);
  });

  test("note appends, set edits, pin/unpin toggles", () => {
    const saved = memory.addMemory({ content: "Original", kind: "note" });
    memory.noteMemory(saved.id, "Appended line");
    expect(memory.getMemory(saved.id)?.content).toBe("Original\nAppended line");

    memory.updateMemory(saved.id, { title: "renamed", tags: "a,b" });
    const edited = memory.getMemory(saved.id);
    expect(edited?.title).toBe("renamed");
    expect(edited?.tags).toBe("a,b");

    expect(memory.setPinned(saved.id, true).pinned).toBe(1);
    expect(memory.setPinned(saved.id, false).pinned).toBe(0);
    expect(() => memory.updateMemory(9999, { title: "x" })).toThrow(/no memory/);
    expect(() => memory.updateMemory(saved.id, { content: " " })).toThrow(/empty/);
    expect(memory.memoryEvents(saved.id).length).toBeGreaterThan(2);
  });

  test("injection block respects the character budget", () => {
    for (let i = 0; i < 20; i += 1) {
      memory.addMemory({ content: `Filler memory number ${i} with some padding text`, kind: "note" });
    }

    const block = memory.renderMemoryBlock(300);
    expect(block.length).toBeLessThanOrEqual(300 + 80);
    expect(block).toMatch(/more memor|y not shown/);
    expect(memory.renderMemoryBlock(0)).toBe("");
    expect(memory.renderMemoryBlock(10)).toBe("");
  });

  test("delete removes the row and refreshes the snapshot", () => {
    const doomed = memory.addMemory({ content: "Doomed fact", kind: "fact" });
    expect(memory.deleteMemory(doomed.id)).toBe(true);
    expect(memory.getMemory(doomed.id)).toBeNull();
    expect(memory.deleteMemory(doomed.id)).toBe(false);
    expect(readFileSync(memory.MEMORY_MD_PATH, "utf8")).not.toContain("Doomed fact");
  });

  test("stats summarise the store", () => {
    const stats = memory.memoryStats();
    expect(stats.total).toBe(memory.countMemories());
    expect(stats.byKind.note).toBeGreaterThan(0);
    expect(stats.updated).not.toBe("");
  });

  test("argument parser separates flags from text", () => {
    const parsed = memory.parseMemoryArgs(
      '"quoted text here" --kind=fact --tags=a,b --pin --title="My title"',
    );
    expect(parsed.text).toBe("quoted text here");
    expect(parsed.flags.kind).toBe("fact");
    expect(parsed.flags.tags).toBe("a,b");
    expect(parsed.flags.title).toBe("My title");
    expect(parsed.pin).toBe(true);
    expect(memory.tokenize('one "two three" four')).toEqual(["one", "two three", "four"]);
  });
});

afterAll(() => {
  memory.closeMemoryDb();
  rmSync(sandbox, { recursive: true, force: true });
});
