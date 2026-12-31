import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = mkdtempSync(join(tmpdir(), "cucode-persona-memory-"));
const previousDb = process.env.CUCODE_MEMORY_DB;
const previousMd = process.env.CUCODE_MEMORY_MD;
process.env.CUCODE_MEMORY_DB = join(root, "memory.db");
process.env.CUCODE_MEMORY_MD = join(root, "MEMORY.md");
const memory = await import("../src/memory");
const { personaMemoryScope } = await import("../src/plugins/personaProfiles");

afterAll(() => {
  memory.closeMemoryDb();
  if (previousDb === undefined) delete process.env.CUCODE_MEMORY_DB;
  else process.env.CUCODE_MEMORY_DB = previousDb;
  if (previousMd === undefined) delete process.env.CUCODE_MEMORY_MD;
  else process.env.CUCODE_MEMORY_MD = previousMd;
  rmSync(root, { recursive: true, force: true });
});

describe("persona memory isolation", () => {
  test("each persona has a separate namespace", () => {
    const aliceScope = personaMemoryScope("Alice");
    const bobScope = personaMemoryScope("Bob");
    const alice = memory.addMemory({ content: "Alice's private fact", persona: aliceScope });
    memory.addMemory({ content: "Bob's private fact", persona: bobScope });

    expect(memory.listMemories(undefined, aliceScope).map((row) => row.id)).toEqual([alice.id]);
    expect(memory.listMemories(undefined, bobScope).map((row) => row.id)).not.toContain(alice.id);
    expect(memory.searchMemories("Alice", undefined, { persona: bobScope })).toEqual([]);
    expect(memory.renderMemoryBlock(4000, memory.activeMemories(aliceScope))).toContain("Alice's private fact");
    expect(memory.renderMemoryBlock(4000, memory.activeMemories(bobScope))).not.toContain("Alice's private fact");
  });
});
