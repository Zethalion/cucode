import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatMessage } from "../src/api";
import { loadConfig, type Config } from "../src/config";
import {
  MODE_NOTE,
  ensureModeNoteMessages,
  modeDisabledMessage,
  modeIndicator,
  modeSwitchNote,
  normalizeMode,
  type AgentMode,
} from "../src/mode";
import { ensureModeNote } from "../src/sessions";
import { BUILTIN_TOOL_NAMES, enabledToolDefinitions, runTool } from "../src/tools";
import { allToolDefinitions } from "../src/menu";
import { renderScreen, statusSegments, type ScreenState } from "../src/ui";

const scratch = mkdtempSync(join(tmpdir(), "cucode-mode-"));
const config: Config = loadConfig(scratch);

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("agent mode values", () => {
  test("normalizeMode falls back to build for unknown or legacy values", () => {
    expect(normalizeMode(undefined)).toBe("build");
    expect(normalizeMode("plan")).toBe("plan");
    expect(normalizeMode("build")).toBe("build");
    expect(normalizeMode("anything")).toBe("build");
  });

  test("each mode has a distinct indicator and tail note", () => {
    expect(modeIndicator("plan")).toBe("PLAN read-only");
    expect(modeIndicator("build")).toBe("BUILD read-write");
    expect(modeSwitchNote("plan")).toContain(MODE_NOTE);
    expect(modeSwitchNote("plan")).toContain("read-only");
    expect(modeSwitchNote("build")).toContain("read-write");
    expect(modeSwitchNote("plan")).not.toBe(modeSwitchNote("build"));
  });
});

describe("plan mode restricts tools, build mode restores them", () => {
  test("plan mode offers only read tools", () => {
    const names: string[] = allToolDefinitions("plan").map((t) => t.function.name);
    expect(names).not.toContain("write_file");
    expect(names).not.toContain("edit_file");
    expect(names).not.toContain("shell");
    for (const readTool of ["read_file", "glob", "grep", "remember", "recall", "skill", "ask_user"]) {
      expect(names).toContain(readTool);
    }
  });

  test("build mode offers every built-in", () => {
    // A subagent needs a provider slot to run in, so the full registry appears
    // only where the server decodes more than one conversation at a time.
    const roomy: Config = { ...config, providerParallel: 2 };
    const names: string[] = enabledToolDefinitions(roomy, "build").map((t) => t.function.name);
    expect(names).toEqual([...BUILTIN_TOOL_NAMES]);
    // Pin the one-slot case rather than trusting whatever the saved config
    // detected: a live serve that answers batch_slots 2 makes the real config
    // roomy, and the assertion then measures the machine instead of the rule.
    const tight: Config = { ...config, providerParallel: 1 };
    expect(enabledToolDefinitions(tight, "build").map((t) => t.function.name)).not.toContain("subagent");
  });

  test("a write call arriving in plan mode is refused in words", async () => {
    await expect(
      runTool("write_file", JSON.stringify({ path: "x.txt", content: "hi" }), config, scratch, undefined, undefined, "plan"),
    ).rejects.toThrow(/unavailable in plan mode/);
    expect(modeDisabledMessage("write_file", "plan")).toContain("write_file");
    expect(modeDisabledMessage("edit_file", "plan")).toContain("edit_file");
  });

  test("a read tool still runs in plan mode", async () => {
    const output = await runTool("glob", JSON.stringify({ pattern: "src/config.ts" }), config, join(import.meta.dir, ".."), undefined, undefined, "plan");
    expect(output).toContain("src/config.ts");
  });
});

describe("mode note rides at the tail, never the head", () => {
  test("build mode with no note appended needs nothing", () => {
    const messages: ChatMessage[] = [{ role: "system", content: "HEAD" }];
    expect(ensureModeNoteMessages(messages, "build")).toBe(false);
    expect(messages).toEqual([{ role: "system", content: "HEAD" }]);
  });

  test("switching to plan appends a tail system note and keeps the head byte-identical", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "HEAD" },
      { role: "user", content: "go" },
    ];
    expect(ensureModeNoteMessages(messages, "plan")).toBe(true);
    expect(messages[0].content).toBe("HEAD");
    expect(messages.length).toBe(3);
    expect(messages[2].role).toBe("system");
    expect(String(messages[2].content)).toContain(MODE_NOTE);
    expect(ensureModeNoteMessages(messages, "plan")).toBe(false);
  });

  test("switching back to build replaces the tail plan note instead of stacking", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "HEAD" },
      { role: "user", content: "go" },
      { role: "system", content: modeSwitchNote("plan") },
    ];
    expect(ensureModeNoteMessages(messages, "build")).toBe(true);
    expect(messages.length).toBe(3);
    expect(String(messages[2].content)).toBe(modeSwitchNote("build"));
    expect(messages[0].content).toBe("HEAD");
  });

  test("ensureModeNote updates tokensUsed and leaves the head untouched", () => {
    const st = {
      messages: [{ role: "system", content: "HEAD" }, { role: "user", content: "go" }],
      tokensUsed: 1,
      mode: "plan" as AgentMode,
    } as any;
    ensureModeNote(st);
    expect(st.messages[0].content).toBe("HEAD");
    expect(st.messages.length).toBe(3);
    expect(st.tokensUsed).toBeGreaterThan(1);
  });
});

const base: ScreenState = {
  cols: 100,
  rows: 30,
  config,
  entries: [{ kind: "assistant", text: "hi" }],
  input: "",
  cursor: 0,
  speed: null,
  usedTokens: 10,
  streaming: false,
  activeJobs: 0,
  scrollOffset: 0,
  queueCount: 0,
  confirm: null,
  filePopup: null,
  suggestions: null,
  statusNote: "",
  imagePopup: null,
  tabs: [{ kind: "session", label: "new", index: 0, active: true, streaming: false }],
  tabScroll: 0,
  sessionPopup: null,
  menu: null,
};

describe("status bar mode indicator", () => {
  test("plan and build render distinct colors and text", () => {
    const plan = renderScreen({ ...base, mode: "plan" });
    const build = renderScreen({ ...base, mode: "build" });
    const planStatus = plan.lines[plan.lines.length - 1];
    const buildStatus = build.lines[build.lines.length - 1];
    expect(strip(planStatus)).toContain("PLAN read-only");
    expect(strip(buildStatus)).toContain("BUILD read-write");
    expect(planStatus).toContain("\x1b[36;1m");
    expect(buildStatus).toContain("\x1b[32;1m");
  });

  test("status bar shows the configured thinking level", () => {
    const screen = renderScreen({
      ...base,
      config: { ...config, thinkingLevel: "high" },
    });
    const status = strip(screen.lines[screen.lines.length - 1]);
    expect(status).toContain("think high");
  });

  test("the mode segment is a clickable toggle region covering its own text", () => {
    const screen = renderScreen({ ...base, mode: "plan" });
    const region = screen.clickRegions.find((r) => r.modeToggle);
    expect(region).toBeDefined();
    expect(region!.start).toBe(screen.lines.length);
    const segs = statusSegments({ ...base, mode: "plan" });
    const statusLine = strip(screen.lines[screen.lines.length - 1]);
    const at = statusLine.slice(region!.xStart! - 1, region!.xEnd! - 1);
    expect(at).toBe(segs.mode);
  });
});
