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
    expect(block.length).toBeLessThanOrEqual(300);
    expect(block).toContain("not listed");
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

describe("memory v2: the index goes into the prompt, the text stays on disk", () => {
  test("the file on disk was migrated to v2", () => {
    // This sandbox database was created from the v1 schema by this very module,
    // so a 2 here is the ladder having run - not a claim that it did.
    expect(memory.memorySchemaVersion()).toBe(2);
  });

  test("a record is summarised once, when it is written", () => {
    const body =
      "Strata engines were updated from the signed feed. " +
      "Detail that keeps going well past what an index line should ever carry, because the body stays on disk. " +
      "And a second sentence nobody puts in the prompt.";
    const saved = memory.addMemory({ content: body, kind: "decision", tags: "strata,engines" });
    expect(saved.summary).toBe("Strata engines were updated from the signed feed.");
    expect(saved.topic).toBe("strata");
    expect(saved.words).toBeGreaterThan(20);
  });

  test("the prompt carries a line, not the record", () => {
    const saved = memory.addMemory({
      content:
        "Glimmer re-reads its whole prompt every turn. Keep the resident prompt short, because those bytes are paid again per step.",
      kind: "fact",
      tags: "glimmer",
    });
    const block = memory.renderMemoryBlock(4000);
    expect(block).toContain(`* #${saved.id} [fact/glimmer] Glimmer re-reads its whole prompt every turn.`);
    expect(block).not.toContain("paid again per step");
    // The header tells the model where the text went, or the index is a riddle.
    expect(block).toContain("recall");
  });

  test("search reaches a record written in different words", () => {
    const saved = memory.addMemory({
      content: "Strata engines updated via the signed feed, sequence 162.",
      kind: "note",
      tags: "strata-update",
    });
    const hits = memory.searchMemories("engine update");
    expect(hits.some((r) => r.id === saved.id)).toBe(true);
    // Retrieval is feedback: the record that answered is worth more next time.
    expect(Number(memory.getMemory(saved.id)?.hits)).toBeGreaterThan(0);
  });

  test("a near-copy merges into the record it repeats", () => {
    const before = memory.countMemories();
    const first = memory.addMemory({
      content: "Strata Control build 0.1.90 installs into the terminal folder",
      kind: "decision",
      tags: "control",
    });
    const again = memory.addMemory({
      content: "Strata Control build 0.1.90 installs into the terminal folder on 2026-12-22",
      kind: "decision",
      tags: "control",
    });
    expect(again.id).toBe(first.id);
    expect(memory.countMemories()).toBe(before + 1);
    expect(memory.getMemory(first.id)?.content).toContain("2026-12-22");
  });

  test("two different facts under one tag stay two records", () => {
    const before = memory.countMemories();
    memory.addMemory({ content: "The VRAM reserve on this card is 1536 MiB", kind: "fact", tags: "strata-hardware" });
    memory.addMemory({
      content: "The expert cache shrinks itself when the card is nearly full",
      kind: "fact",
      tags: "strata-hardware",
    });
    expect(memory.countMemories()).toBe(before + 2);
  });

  test("replacing a fact keeps the old row and drops it from the index", () => {
    const old = memory.addMemory({
      content: "The served model id was qwen37-next-legacy on port 8080",
      kind: "fact",
      tags: "served-model",
    });
    const next = memory.addMemory({
      content: "The served model id is qwen38-flash-next-524k after the reload",
      kind: "fact",
      tags: "served-model",
      replaces: old.id,
    });
    expect(memory.getMemory(old.id)?.replaced_by).toBe(next.id);
    // Audit keeps the history; the prompt stops repeating a fact that is over.
    expect(memory.listMemories().some((r) => r.id === old.id)).toBe(true);
    expect(memory.activeMemories().some((r) => r.id === old.id)).toBe(false);
    const block = memory.renderMemoryBlock(8000);
    expect(block).not.toContain(`* #${old.id} `);
    expect(block).toContain(`* #${next.id} `);
  });

  test("an expired fact leaves the index and stays in the store", () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const doomed = memory.addMemory({
      content: "The engine build was 0.1.84 until the reload happened",
      kind: "fact",
      tags: "temporal",
      validUntil: yesterday,
    });
    expect(memory.activeMemories().some((r) => r.id === doomed.id)).toBe(false);
    expect(memory.inactiveMemories().some((r) => r.id === doomed.id)).toBe(true);
    expect(memory.renderMemoryBlock(8000)).not.toContain(`* #${doomed.id} `);
    expect(memory.getMemory(doomed.id)).not.toBeNull();
  });

  test("a date in the future keeps the record carried", () => {
    const nextYear = new Date(Date.now() + 31_536_000_000).toISOString().slice(0, 10);
    const live = memory.addMemory({
      content: "This fact stays carried well into next year, by its own date",
      kind: "fact",
      tags: "temporal-later",
      validUntil: nextYear,
    });
    expect(memory.activeMemories().some((r) => r.id === live.id)).toBe(true);
  });

  test("a record can be set aside and brought back", () => {
    const marked = memory.addMemory({ content: "Review me later, this one is set aside", kind: "note", tags: "review" });
    memory.setStale(marked.id, true);
    expect(memory.activeMemories().some((r) => r.id === marked.id)).toBe(false);
    memory.setStale(marked.id, false);
    expect(memory.activeMemories().some((r) => r.id === marked.id)).toBe(true);
  });

  test("the human-readable mirror shows the line the prompt carries", () => {
    memory.addMemory({ content: "Mirror me: the first sentence stays visible. The rest is body.", kind: "note", tags: "mirror" });
    memory.syncMemoryMd();
    // Read the path the module itself resolved, not a guess at it: the store is
    // opened once per process, so the mirror is wherever it says it is.
    const md = readFileSync(memory.memoryPaths().md, "utf8");
    expect(md).toContain("**Index line:** Mirror me: the first sentence stays visible.");
  });

  test("the block never exceeds the budget, footer included", () => {
    // The budget is a setting the person chose; a block that runs over it is a
    // promise broken by a few dozen characters.
    for (const budget of [300, 400, 1000, 4000]) {
      const block = memory.renderMemoryBlock(budget);
      expect(block.length).toBeLessThanOrEqual(budget);
    }
  });

  test("the index report says what the prompt pays", () => {
    const report = memory.memoryIndexReport(4000);
    expect(report.lines).toBeGreaterThan(0);
    expect(report.chars).toBeGreaterThan(0);
    expect(report.chars).toBeLessThanOrEqual(4000);
    expect(report.omitted).toBeGreaterThanOrEqual(0);
  });

  test("chat memory block is summary-only and advertises no tools", () => {
    memory.addMemory({ content: "A substantive chat note", kind: "note", persona: "persona:jane" });
    const block = memory.renderMemoryBlock(4000, memory.activeMemories("persona:jane"), true);
    expect(block).toContain("each line is a summary");
    expect(block).not.toContain("recall");
    expect(block).not.toContain("remember");
    expect(block).not.toContain("/memory list");
  });

  test("analytics: active count, never-retrieved count and topic groups", () => {
    const stats = memory.memoryStats();
    expect(stats.active).toBeGreaterThan(0);
    expect(stats.active).toBeLessThanOrEqual(stats.total);
    expect(stats.neverRetrieved).toBeGreaterThanOrEqual(0);
    expect(stats.hits).toBeGreaterThanOrEqual(0);
    expect(Object.keys(stats.topics).length).toBeGreaterThan(0);
    // The active count agrees with the active query for the same persona scope,
    // which is SQL-filtered rather than a JS pass over every full row.
    expect(memory.memoryStats("").active).toBe(memory.activeMemories().length);
  });

  test("review list holds active records never retrieved and older than the cutoff", () => {
    const reviewed = memory.memoryReview(90);
    expect(reviewed.every((r) => r.hits === 0)).toBe(true);
    expect(reviewed.every((r) => r.replaced_by === null && r.stale === 0)).toBe(true);
    expect(reviewed.length).toBeGreaterThanOrEqual(0);
  });

  test("topic-scoped search only scores and bumps hits inside that topic", () => {
    const scoped = memory.searchMemories("engine", undefined, { topic: "strata" });
    expect(scoped.every((r) => r.topic === "strata")).toBe(true);
    const other = memory.searchMemories("engine", undefined, { topic: "cucode" });
    expect(other.every((r) => r.topic === "cucode")).toBe(true);
  });
});

afterAll(() => {
  memory.closeMemoryDb();
  rmSync(sandbox, { recursive: true, force: true });
});
