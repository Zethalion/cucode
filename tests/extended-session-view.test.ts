import { describe, expect, test } from "bun:test";
import { toWireMessage } from "../src/api";
import { loadConfig } from "../src/config";
import { buildFullStatsRows } from "../src/stats";
import { sessionViewTabs, state, tabs } from "../src/sessions";
import { config } from "../src/main";
import { getTranscriptRender } from "../src/render";
import { renderHeaderTabs, renderScreen, renderStatsView, renderSysView, type TabInfo } from "../src/ui";

const strip = (text: string) => text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const session = (label: string, index: number): TabInfo => ({
  kind: "session",
  label,
  index,
  active: index === 0,
  streaming: false,
});
const view = (name: "chat" | "stats" | "sys", active = false): TabInfo => ({
  kind: "view",
  view: name,
  label: name === "chat" ? "Chat" : name === "stats" ? "Stats" : "Sys",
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

  test("view tabs have black inter-tab gaps", () => {
    const { line } = renderHeaderTabs(
      [view("chat", true), view("stats"), view("sys")],
      100,
      0,
      { prefix: "", wordmark: false, newButton: false, blackSessionGaps: true },
    );
    expect(line.split("\x1b[40m \x1b[0m").length - 1).toBe(3);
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
      base({ sessionTabs: [view("chat", true), view("stats"), view("sys"), shell] }),
    );
    const plain = screen.lines.map(strip);
    expect(plain[0]).not.toContain("bun test");
    expect(plain[1]).toContain("Chat");
    expect(plain[1]).toContain("Stats");
    expect(plain[1]).toContain("Sys");
    expect(plain[1]).toContain("bun test");

    const secondBar = screen.clickRegions.filter((region) => region.start === 2);
    expect(secondBar.map((region) => region.sessionView)).toEqual(
      expect.arrayContaining(["chat", "stats", "sys"]),
    );
    expect(secondBar.some((region) => region.jobId === 7)).toBe(true);
  });

  test("the second bar includes the Sys view tab", () => {
    const originalExtended = config.extendedSessionView;
    const originalLength = tabs.length;
    if (!tabs.length) tabs.push(state);
    config.extendedSessionView = true;
    try {
      const views = sessionViewTabs().map((tab) => tab.view);
      expect(views.slice(0, 3)).toEqual(["chat", "stats", "sys"]);
    } finally {
      config.extendedSessionView = originalExtended;
      if (tabs.length > originalLength) tabs.length = originalLength;
    }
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

  test("Sys renders every system message and hides other roles", () => {
    const full = renderSysView(
      [
        { role: "system", content: "first system prompt" },
        { role: "user", content: "not a system message" },
        { role: "system", content: "second system prompt" },
      ],
      false,
      100,
    );
    const text = full.lines.map(strip).join("\n");
    expect(text).toContain("system messages");
    expect(text).toContain("first system prompt");
    expect(text).toContain("second system prompt");
    expect(text).not.toContain("not a system message");
  });

  test("Debug raw mode exposes complete JSON system messages", () => {
    const full = renderSysView(
      [{ role: "system", content: "raw prompt", reasoning_content: "raw reasoning" }],
      true,
      100,
    );
    const text = full.lines.map(strip).join("\n");
    expect(text).toContain("raw JSON");
    expect(text).toContain('"role": "system"');
    expect(text).toContain('"reasoning_content": "raw reasoning"');
  });

  test("the transcript renderer switches Sys content when raw mode changes", () => {
    const originalView = state.sessionView;
    const originalMessages = state.messages;
    const originalRaw = config.debugRawSys;
    state.sessionView = "sys";
    state.messages = [
      { role: "system", content: "integration system prompt" },
      { role: "user", content: "not shown in Sys" },
    ];
    config.debugRawSys = false;
    try {
      const readable = getTranscriptRender(100, 30);
      expect(readable.lines.map(strip).join("\n")).toContain("integration system prompt");
      config.debugRawSys = true;
      const raw = getTranscriptRender(100, 30);
      const text = raw.lines.map(strip).join("\n");
      expect(text).toContain('"role": "system"');
      expect(text).not.toContain("not shown in Sys");
    } finally {
      state.sessionView = originalView;
      state.messages = originalMessages;
      config.debugRawSys = originalRaw;
    }
  });

  test("Sys headings include message timestamps and a legacy fallback", () => {
    const at = Date.UTC(2026, 0, 2, 3, 4, 5);
    const legacyAt = at - 60_000;
    const stamp = (value: number) => new Date(value).toTimeString().slice(0, 8);
    const full = renderSysView(
      [
        { role: "system", content: "stamped prompt", timestamp: at },
        { role: "system", content: "legacy prompt" },
      ],
      false,
      120,
      legacyAt,
    );
    const text = full.lines.map(strip).join("\n");
    expect(text).toContain(`system message 1 · ${stamp(at)}`);
    expect(text).toContain(`system message 2 · ${stamp(legacyAt)}`);
  });

  test("UI timestamps are omitted from provider wire messages", () => {
    expect(toWireMessage({ role: "system", content: "prompt", timestamp: 123 })).toEqual({
      role: "system",
      content: "prompt",
    });
  });

  test("overflowing Sys content gets the transcript scrollbar", () => {
    const originalView = state.sessionView;
    const originalMessages = state.messages;
    const originalRaw = config.debugRawSys;
    state.sessionView = "sys";
    state.messages = [{ role: "system", content: "long system prompt ".repeat(30) }];
    config.debugRawSys = false;
    try {
      const render = getTranscriptRender(40, 5);
      expect(render.showBar).toBe(true);
      const screen = renderScreen(
        base({
          transcript: render,
          sessionTabs: [view("chat"), view("stats"), view("sys", true)],
        }),
      );
      expect(screen.scrollbar).not.toBeNull();
    } finally {
      state.sessionView = originalView;
      state.messages = originalMessages;
      config.debugRawSys = originalRaw;
    }
  });
});
