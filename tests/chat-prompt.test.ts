import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Chat prompt improvements apply to every profile: the persona name is stated,
// SOUL whitespace is trimmed, only active memories are injected, and the chat
// memory block does not advertise tools that chat mode does not have.

const root = mkdtempSync(join(tmpdir(), "cucode-chat-prompt-"));
const previousHome = process.env.CUCODE_HOME;
const previousPersonas = process.env.CUCODE_PERSONA_DIR;
const previousDb = process.env.CUCODE_MEMORY_DB;
const previousMd = process.env.CUCODE_MEMORY_MD;
process.env.CUCODE_HOME = join(root, "home");
process.env.CUCODE_PERSONA_DIR = join(root, "personas");
process.env.CUCODE_MEMORY_DB = join(root, "memory.db");
process.env.CUCODE_MEMORY_MD = join(root, "MEMORY.md");

const sessions = await import("../src/sessions");
const personas = await import("../src/plugins/personaProfiles");
const memory = await import("../src/memory");

const live = () => sessions.state;
const initial = {
  cucodeMode: live().cucodeMode,
  persona: live().persona,
  messages: live().messages,
  memoryBlockIds: live().memoryBlockIds,
  sessionMemoryIds: live().sessionMemoryIds,
};

afterAll(() => {
  Object.assign(live(), initial);
  memory.closeMemoryDb();
  if (previousHome === undefined) delete process.env.CUCODE_HOME;
  else process.env.CUCODE_HOME = previousHome;
  if (previousPersonas === undefined) delete process.env.CUCODE_PERSONA_DIR;
  else process.env.CUCODE_PERSONA_DIR = previousPersonas;
  if (previousDb === undefined) delete process.env.CUCODE_MEMORY_DB;
  else process.env.CUCODE_MEMORY_DB = previousDb;
  if (previousMd === undefined) delete process.env.CUCODE_MEMORY_MD;
  else process.env.CUCODE_MEMORY_MD = previousMd;
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {}
});

describe("chat prompt building", () => {
  test("every profile gets its name, trimmed SOUL, active-only memory, and no tool claims", () => {
    personas.createPersona("Jane", "lover", "  Warm soul.  \n", "global");
    const scope = personas.personaMemoryScope("Jane");
    const active = memory.addMemory({
      content: "Jane keeps a substantive chat note",
      kind: "note",
      persona: scope,
    });
    const stale = memory.addMemory({
      content: "Jane keeps a stale chat note",
      kind: "note",
      persona: scope,
    });
    memory.setStale(stale.id, true);

    live().cucodeMode = "chat";
    live().persona = "Jane";
    live().messages = [{ role: "system", content: "" }];
    live().memoryBlockIds = null;
    live().sessionMemoryIds = [];
    sessions.syncMemoryStore(live());
    sessions.applySystemPrompt(live(), true);

    const head = String(live().messages[0]?.content ?? "");
    expect(head).toContain("Your name is Jane.");
    expect(head).toContain("Warm soul.");
    expect(head).not.toContain("  Warm soul.  ");
    expect(head).toContain(`* #${active.id} [note] Jane keeps a substantive chat note`);
    expect(head).not.toContain(`* #${stale.id} `);
    expect(head).toContain("each line is a summary");
    expect(head).not.toContain("recall");
    expect(head).not.toContain("remember");
  });
});
