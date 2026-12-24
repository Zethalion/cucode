import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderScreen, type MemoryManagerState, type ScreenState } from "../src/ui";
import type { MemoryRow } from "../src/memory";

const config = loadConfig();

const row = (over: Partial<MemoryRow>): MemoryRow => ({
  id: 1,
  kind: "note",
  title: "",
  content: "some stored fact",
  tags: "",
  source: "session",
  pinned: 0,
  created: "2025-01-01T00:00:00Z",
  updated: "2025-01-02T03:04:00Z",
  // The v2 fields: the database always has them, so a fixture says so too.
  summary: "some stored fact",
  topic: "",
  replaces: null,
  replaced_by: null,
  valid_until: "",
  stale: 0,
  words: 3,
  hits: 0,
  last_hit: "",
  ...over,
});

const base: ScreenState = {
  cols: 120,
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
  queued: null,
  confirm: null,
  filePopup: null,
  suggestions: null,
  transcript: undefined,
  statusNote: "",
  imagePopup: null,
  tabs: [{ kind: "session", label: "new", index: 0, active: true, streaming: false }],
  tabScroll: 0,
  sessionPopup: null,
  menu: null,
};

const mmScreen = (over: Partial<MemoryManagerState>) =>
  renderScreen({
    ...base,
    memoryPopup: {
      mode: "list",
      records: [row({ id: 1, title: "first record" }), row({ id: 2, kind: "preference", title: "second" })],
      index: 0,
      notice: "",
      editId: null,
      editKind: "note",
      editTitle: "",
      editContent: "",
      editTags: "",
      editPinned: false,
      editField: 2,
      ...over,
    },
  });

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const text = (s: ReturnType<typeof mmScreen>) => s.lines.map(strip).join("\n");

describe("memory manager popup", () => {
  test("list mode shows records and a content preview hint", () => {
    const out = text(mmScreen({}));
    expect(out).toContain("memory records (2)");
    expect(out).toContain("#  1");
    expect(out).toContain("first record");
    expect(out).toContain("some stored fact"); // preview of the selection
    expect(out).toContain("▸");
  });

  test("pinned records carry the marker", () => {
    const out = text(
      mmScreen({ records: [row({ id: 3, pinned: 1, title: "kept" })] }),
    );
    expect(out).toContain("●");
    expect(out).toContain("kept");
  });

  test("view mode shows metadata and full content", () => {
    const out = text(mmScreen({ mode: "view", index: 1 }));
    expect(out).toContain("#2 · preference");
    expect(out).toContain("some stored fact");
    expect(out).toContain("[Esc] back");
  });

  test("edit mode shows the form and its buttons", () => {
    const out = text(
      mmScreen({
        mode: "edit",
        editId: 2,
        editKind: "preference",
        editTitle: "second",
        editContent: "likes tabs over spaces",
        editField: 2,
      }),
    );
    expect(out).toContain("memory — edit #2");
    expect(out).toContain("preference");
    expect(out).toContain("○ pinned");
    expect(out).toContain("title   second");
    expect(out).toContain("likes tabs over spaces");
    expect(out).toContain("[Enter] save");
    expect(out).toContain("[Tab] field");
  });

  test("all modes share one box height", () => {
    const rowsOf = (over: Partial<MemoryManagerState>) =>
      mmScreen(over).lines.filter((l) => strip(l).includes("│") || strip(l).includes("─")).length;
    expect(rowsOf({})).toBe(rowsOf({ mode: "view" }));
    expect(rowsOf({})).toBe(rowsOf({ mode: "edit" }));
  });

  test("a notice replaces the hint strip in place", () => {
    const out = text(mmScreen({ notice: "Created #1." }));
    expect(out).toContain("! Created #1.");
    expect(out).not.toContain("some stored fact");
  });

  test("empty list explains how to start", () => {
    const out = text(mmScreen({ records: [] }));
    expect(out).toContain("no memories yet");
  });
});
