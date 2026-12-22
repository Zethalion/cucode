import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { buildFullStatsRows } from "../src/stats";
import { renderHeaderTabs, renderScreen, renderStatsView, type TabInfo } from "../src/ui";

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const session = (label: string, index: number): TabInfo => ({
  kind: "session",
  label,
  index,
  active: index === 0,
  streaming: false,
});
const view = (name: "chat" | "stats", active = false): TabInfo => ({
  kind: "view",
  view: name,
  label: name === "chat" ? "Chat" : "Stats",
  active,
  streaming: false,
});

const base = (over: any = {}): any => ({
  cols: 100,
  rows: 20,
  config: loadConfig(),
  entries: [],
  input: "",
  cursor: 0,
  menu: null,
  speed: null,
  usedTokens: 0,
  streaming: false,
  scrollOffset: 0,
  queueCount: 0,
  confirm: null,
  filePopup: null,
  suggestions: null,
  tabs: [session("one", 0)],
  tabScroll: 0,
  ...over,
});

describe("extended session view", () => {
  test("session tabs have an explicit black inter-tab gap", () => {
    const { line } = renderHeaderTabs([session("one", 0), session("two", 1)], 100, 0, {
      blackSessionGaps: true,
    });
    expect(line).toContain("\x1b[40m \x1b[0m");
  });

  test("the second bar shows Chat, Stats and the active session shell tab", () => {
    const shell: TabInfo = {
      kind: "shell",
      label: "bun test",
      jobId: 7,
      owner: 0,
      active: false,
      streaming: true,
    };
    const screen = renderScreen(
      base({ sessionTabs: [view("chat", true), view("stats"), shell] }),
    );
    const plain = screen.lines.map(strip);
    expect(plain[0]).not.toContain("bun test");
    expect(plain[1]).toContain("Chat");
    expect(plain[1]).toContain("Stats");
    expect(plain[1]).toContain("bun test");

    const secondBar = screen.clickRegions.filter((region) => region.start === 2);
    expect(secondBar.map((region) => region.sessionView)).toEqual(
      expect.arrayContaining(["chat", "stats"]),
    );
    expect(secondBar.some((region) => region.jobId === 7)).toBe(true);
  });

  test("stats rows and their hit regions start below both bars", () => {
    const screen = renderScreen(
      base({
        sessionTabs: [view("chat"), view("stats", true)],
        statsRows: ["requests: 1"],
      }),
    );
    const statsRegions = screen.clickRegions.filter((region) => region.statsBox);
    expect(statsRegions.length).toBeGreaterThan(0);
    for (const region of statsRegions) expect(region.start).toBeGreaterThanOrEqual(3);
  });

  test("Stats tab renders a full-size view with additional session details", () => {
    const rows = buildFullStatsRows(
      {
        turnSamples: [],
        tokensUsed: 123,
        session: {
          id: "session-id",
          name: "demo session",
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-02T00:00:00Z",
        },
        messages: [{}, {}],
        entries: [{}],
        pagedBase: 2,
        queue: [{}],
        pendingShell: [{}],
        genTokensTotal: 456,
        inferMsTotal: 789,
        mode: "build",
        streaming: false,
      },
      { model: "mock-model", maxContext: 4096 },
    );
    const full = renderStatsView(rows, 100);
    const screen = renderScreen(
      base({
        transcript: full,
        statsRows: null,
        scrollOffset: Number.MAX_SAFE_INTEGER,
        sessionTabs: [view("chat"), view("stats", true)],
      }),
    );
    const text = screen.lines.map(strip).join("\n");
    expect(full.lines.length).toBeGreaterThan(20);
    expect(text).toContain("session statistics");
    expect(text).toContain("demo session");
    expect(text).toContain("mock-model");
    expect(text).toContain("generated tok");
    expect(text).toContain("456");
    expect(text).not.toContain("esc or click outside");
    expect(screen.clickRegions.filter((region) => region.statsBox).length).toBe(0);
  });
});
