import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Code and chat are separate instances, and memory follows the folder and the
// persona. Both are file-layout decisions, so the tests read the layout the way
// the next launch will: through a throwaway CUCODE_HOME and temp folders.
const root = mkdtempSync(join(tmpdir(), "cucode-split-"));
const previousHome = process.env.CUCODE_HOME;
const previousDb = process.env.CUCODE_MEMORY_DB;
const previousMd = process.env.CUCODE_MEMORY_MD;
process.env.CUCODE_HOME = join(root, "home");
delete process.env.CUCODE_MEMORY_DB;
delete process.env.CUCODE_MEMORY_MD;

const session = await import("../src/session");
const memory = await import("../src/memory");

afterAll(() => {
  memory.closeMemoryDb();
  if (previousHome === undefined) delete process.env.CUCODE_HOME;
  else process.env.CUCODE_HOME = previousHome;
  if (previousDb === undefined) delete process.env.CUCODE_MEMORY_DB;
  else process.env.CUCODE_MEMORY_DB = previousDb;
  if (previousMd === undefined) delete process.env.CUCODE_MEMORY_MD;
  else process.env.CUCODE_MEMORY_MD = previousMd;
  rmSync(root, { recursive: true, force: true });
});

describe("two instances, two strips", () => {
  test("the code key stays bare, so an old layout is still a code layout", () => {
    const code = session.tabLayoutKey("C:/Apps/cucode", "code");
    const chat = session.tabLayoutKey("C:/Apps/cucode", "chat");
    expect(code).not.toContain("|");
    expect(chat).toBe(`${code}|chat`);
  });

  test("each surface keeps its own tabs and neither write clobbers the other", () => {
    session.writeTabLayout("C:/Apps/one", "code", ["aaaa"], 0);
    session.writeTabLayout("C:/Apps/one", "chat", ["bbbb", "cccc"], 1);
    expect(session.readTabLayout("C:/Apps/one", "code")?.tabs).toEqual(["aaaa"]);
    expect(session.readTabLayout("C:/Apps/one", "chat")?.tabs).toEqual(["bbbb", "cccc"]);
    expect(session.readTabLayout("C:/Apps/one", "chat")?.active).toBe(1);
    // A folder that never ran one surface reads as having no strip for it.
    expect(session.readTabLayout("C:/Apps/two", "chat")).toBeNull();
  });

  test("a chat instance lists chat sessions and a code instance lists code", () => {
    const records = [
      { id: "c1", cucodeMode: "code", updatedAt: "" },
      { id: "legacy", updatedAt: "" },
      { id: "h1", cucodeMode: "chat", updatedAt: "" },
    ] as any[];
    expect(session.sessionsForMode(records, "code").map((r) => r.id)).toEqual(["c1", "legacy"]);
    expect(session.sessionsForMode(records, "chat").map((r) => r.id)).toEqual(["h1"]);
  });
});

describe("memory stores", () => {
  test("a folder and each persona in it get their own files", () => {
    const folder = memory.folderStore("C:/Projects/app");
    expect(folder.dbPath.toLowerCase()).toContain(join(".cucode", "memory.db").toLowerCase());
    const nadia = memory.personaStore("C:/Projects/app", "Nadia");
    const otto = memory.personaStore("C:/Projects/app", "Otto");
    expect(nadia.dbPath.toLowerCase()).toContain(join(".cucode", "memory", "nadia.db").toLowerCase());
    expect(otto.dbPath).not.toBe(nadia.dbPath);
    expect(nadia.mdPath).toContain("nadia.MEMORY.md");
    expect(memory.globalStore().dbPath).toContain(join("home", ".cucode", "memory.db"));
  });

  test("switching stores switches the brain, and the old store keeps its facts", () => {
    const alpha = memory.personaStore(join(root, "alpha"), "Nadia");
    const beta = memory.personaStore(join(root, "beta"), "Nadia");

    memory.setActiveStore(alpha);
    const wrote = memory.addMemory({ content: "the alpha folder keeps its own fact", kind: "note" });
    expect(memory.setActiveStore(beta)).toBe(true);
    expect(memory.listMemories(undefined, null).some((row) => row.id === wrote.id)).toBe(false);

    // Same persona, different folder: a clean head, and the other head intact.
    memory.setActiveStore(alpha);
    expect(memory.getMemory(wrote.id)?.content).toContain("alpha folder");
    expect(memory.activeStore().label).toContain("alpha");
  });

  test("an explicit CUCODE_MEMORY_DB pins the store against every switch", () => {
    process.env.CUCODE_MEMORY_DB = join(root, "pinned.db");
    process.env.CUCODE_MEMORY_MD = join(root, "pinned.MEMORY.md");
    expect(memory.setActiveStore(memory.folderStore("C:/Projects/app"))).toBe(false);
    delete process.env.CUCODE_MEMORY_DB;
    delete process.env.CUCODE_MEMORY_MD;
  });
});
