import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Choosing Chat must end at the persona chooser, never at a conversation that
// started with a default persona behind the user's back — even when this
// folder's chat strip already carries an active persona. The chooser opens
// with that persona highlighted, so Enter alone keeps who answers.

const root = mkdtempSync(join(tmpdir(), "cucode-chat-choice-"));
const previousHome = process.env.CUCODE_HOME;
const previousPersonas = process.env.CUCODE_PERSONA_DIR;
const previousDb = process.env.CUCODE_MEMORY_DB;
process.env.CUCODE_HOME = join(root, "home");
process.env.CUCODE_PERSONA_DIR = join(root, "personas");
process.env.CUCODE_MEMORY_DB = join(root, "memory.db");

const sessions = await import("../src/sessions");
const personas = await import("../src/plugins/personaProfiles");
const pickers = await import("../src/pickers");

// switchInstanceMode rebinds the module-level instance state, so it is always
// read through this call, never captured in a const.
const live = () => sessions.state;

// The suite shares one process, and later files (skill-completion) run slash
// commands against this same instance: borrow only the fields the chooser
// touches, and hand them back exactly as they were.
const initial = {
  cucodeMode: live().cucodeMode,
  persona: live().persona,
  startScreen: live().startScreen,
  personaPick: live().personaPick,
  messages: live().messages,
  entries: live().entries,
};

afterAll(() => {
  Object.assign(live(), initial);
  if (previousHome === undefined) delete process.env.CUCODE_HOME;
  else process.env.CUCODE_HOME = previousHome;
  if (previousPersonas === undefined) delete process.env.CUCODE_PERSONA_DIR;
  else process.env.CUCODE_PERSONA_DIR = previousPersonas;
  if (previousDb === undefined) delete process.env.CUCODE_MEMORY_DB;
  else process.env.CUCODE_MEMORY_DB = previousDb;
  // The memory database stays open in this process and Windows locks the file
  // it sits on: try to sweep the sandbox, and leave it to the temp cleaner
  // rather than failing the run over a leftover directory.
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  } catch {}
});

describe("choosing chat mode asks who should answer", () => {
  test("the chooser opens even when a persona is already active", () => {
    personas.createPersona("Abe", "innocent", "");
    personas.createPersona("Nadia", "caregiver", "");
    live().cucodeMode = "chat";
    live().persona = "Nadia";
    live().startScreen = false;
    live().personaPick = null;
    // A chat strip already carrying a conversation must not trigger a saved
    // layout restore that overwrites the active persona in a shared suite.
    live().messages = [
      { role: "system", content: "" },
      { role: "user", content: "existing chat" },
    ];
    pickers.chooseCucodeMode("chat");
    const pick = live().personaPick;
    expect(pick).not.toBeNull();
    expect(pick?.items.some((item) => item.name === "Nadia")).toBe(true);
    // The answering persona is highlighted, not the first row: Enter keeps it.
    const at = pick?.items.findIndex((item) => item.current);
    expect(at).toBeGreaterThan(0);
    expect(pick?.index).toBe(at);
  });

  test("the chooser opens for a folder that has never run chat", () => {
    live().cucodeMode = "chat";
    live().persona = null;
    live().startScreen = true;
    live().personaPick = null;
    pickers.chooseCucodeMode("chat");
    const pick = live().personaPick;
    expect(pick).not.toBeNull();
    expect(pick?.items.some((item) => item.name === "Nadia")).toBe(true);
    // Nobody answers yet, so no row carries the marker and the highlight
    // falls to the first one.
    expect(pick?.index).toBe(0);
  });
});
