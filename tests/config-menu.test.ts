import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderScreen, wrapPromptLines, type MenuState } from "../src/ui";

// A test fixture: pin the default so the developer's saved global config
// (which may have turned a switch on) cannot change what this suite checks.
const config = { ...loadConfig(), showMemoryOps: false };

const menuWith = (
  groups: MenuState["groups"],
  groupIndex = 0,
  notice = "",
): any => ({
  cols: 140,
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
  transcript: null,
  statusNote: "",
  imagePopup: null,
  tabs: [{ kind: "session", label: "new", index: 0, active: true, streaming: false }],
  tabScroll: 0,
  sessionPopup: null,
  menu: { open: true, groups, groupIndex, index: 0, notice },
});

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("config menu popup", () => {
  test("wider than the old 64-col strip", () => {
    const screen = renderScreen(
      menuWith([{ name: "Connection", fields: [{ key: "model", label: "Model", value: "m" }] }]),
    );
    const top = screen.lines.find((l) => strip(l).includes("┌"))!;
    expect(strip(top).trimEnd().length).toBeGreaterThanOrEqual(100);
  });

  test("every submenu tab stays inside the box, however many groups there are", () => {
    // The real group list, Files and Tools included: 11 names no longer fit the
    // 100-column box with the comfortable three-cell gap, and the row must
    // tighten its gaps instead of clipping a name or pushing the right border
    // past the corners.
    const names = [
      "About",
      "Connection",
      "Files",
      "Context",
      "Memory",
      "Tools",
      "Skills",
      "MCP",
      "Plugins",
      "Debug",
      "Agent",
      "Compaction",
    ];
    const groups = names.map((name) => ({
      name,
      fields: [{ key: "model" as const, label: "Model", value: "m" }],
    }));
    const screen = renderScreen(menuWith(groups, 5));
    const text = screen.lines.map(strip);
    const top = text.find((line) => line.includes("┌"))!.trimEnd();
    const tabs = text.find(
      (line) => line.includes("Connection") && line.includes("About"),
    )!.trimEnd();
    for (const name of names) expect(tabs).toContain(name);
    expect(tabs.length).toBe(top.length);
  });

  test("switch fields render as on/off pills", () => {
    const screen = renderScreen(
      menuWith([
        {
          name: "Memory",
          fields: [
            { key: "memoryEnabled", label: "Memory inject", value: "on", cycle: ["on", "off"] },
            { key: "mouseCapture", label: "Mouse capture", value: "off", cycle: ["on", "off"] },
          ],
        },
      ]),
    );
    const text = screen.lines.map(strip).join("\n");
    expect(text).toContain("● on");
    expect(text).toContain("○ off");
  });

  test("memory operations switch is hidden by default", () => {
    expect(config.showMemoryOps).toBe(false);
    const screen = renderScreen(
      menuWith([
        {
          name: "Memory",
          fields: [
            {
              key: "showMemoryOps",
              label: "Memory ops",
              value: config.showMemoryOps ? "show" : "hide",
              cycle: ["show", "hide"],
            },
          ],
        },
      ]),
    );
    const text = screen.lines.map(strip).join("\n");
    expect(text).toContain("Memory ops");
    expect(text).toContain("○ hide");
  });

  test("read-only rows show the selection marker but no text caret", () => {
    // The marker must show even on read-only rows: without it the ↑↓
    // movement through them (the skills' folder paths) looks dead.
    const screen = renderScreen(
      menuWith([
        {
          name: "About",
          fields: [{ key: "about", label: "Version", value: "0.1.0", readonly: true }],
        },
      ]),
    );
    const row = screen.lines.map(strip).find((l) => l.includes("Version"))!;
    expect(row).toContain("▸");
    expect(row).not.toContain("▏");
  });

  test("switch rows carry no text caret", () => {
    const screen = renderScreen(
      menuWith([
        {
          name: "Context",
          fields: [
            { key: "shellMode", label: "Shell mode", value: "auto", cycle: ["auto", "confirm"] },
          ],
        },
      ]),
    );
    const row = screen.lines.map(strip).find((l) => l.includes("Shell mode"))!;
    expect(row).toContain("▸"); // selectable
    expect(row).not.toContain("▏"); // but not free-text editable
  });

  test("the submenu name bar shows its keyboard selection", () => {
    const fixture = menuWith([
      { name: "Small", fields: [{ key: "model", label: "Model", value: "m" }] },
      { name: "Big", fields: [{ key: "model", label: "Model", value: "m" }] },
    ]);
    fixture.menu.index = -1;
    const text = renderScreen(fixture).lines.map(strip).join("\n");
    expect(text).toContain("▸[Small]");
    expect(text).toContain("Use ← / → to switch submenus");
  });

  test("box top stays put when switching submenus of different sizes", () => {
    const groups: MenuState["groups"] = [
      {
        name: "Small",
        fields: [
          { key: "model", label: "Model", value: "m" },
          { key: "apiKey", label: "API key", value: "" },
        ],
      },
      {
        name: "Big",
        fields: Array.from({ length: 8 }, (_, i) => ({
          key: "maxSteps" as const,
          label: `F${i}`,
          value: String(i),
        })),
      },
    ];
    const topOf = (groupIndex: number) =>
      renderScreen(menuWith(groups, groupIndex)).lines.findIndex((l) =>
        strip(l).includes("┌"),
      );
    expect(topOf(0)).toBe(topOf(1));
  });

  test("hint strip explains the selected option", () => {
    const screen = renderScreen(
      menuWith([
        {
          name: "Context",
          fields: [
            {
              key: "shellMode",
              label: "Shell mode",
              value: "auto",
              cycle: ["auto", "confirm"],
              hint: "auto runs commands without asking first.",
            },
          ],
        },
      ]),
    );
    expect(screen.lines.map(strip).join("\n")).toContain(
      "auto runs commands without asking first.",
    );
  });

  test("a notice temporarily replaces the hint", () => {
    const screen = renderScreen(
      menuWith(
        [
          {
            name: "Context",
            fields: [
              {
                key: "shellMode",
                label: "Shell mode",
                value: "auto",
                cycle: ["auto", "confirm"],
                hint: "unique hint text here",
              },
            ],
          },
        ],
        0,
        "Shell mode must be 'auto' or 'confirm'.",
      ),
    );
    const text = screen.lines.map(strip).join("\n");
    expect(text).toContain("! Shell mode must be 'auto' or 'confirm'.");
    expect(text).not.toContain("unique hint text here");
  });
});

describe("system prompt editor", () => {
  const editorWith = (promptEdit: any): any => ({
    ...menuWith([
      {
        name: "Context",
        fields: [{ key: "systemPrompt", label: "System prompt", value: "old text" }],
      },
    ]),
    promptEdit,
  });

  test("wrapPromptLines covers the text with contiguous offsets", () => {
    const text = "one two three four\nsecond line";
    const lines = wrapPromptLines(text, 12);
    // Offsets never overlap and every character belongs to exactly one row.
    let covered = "";
    for (const l of lines) covered += text.slice(l.start, l.end);
    expect(covered.replace(/\n/g, "")).toBe(text.replace(/\n/g, ""));
    // The newline breaks a row: no wrapped row contains one.
    expect(lines.every((l) => !l.text.includes("\n"))).toBe(true);
    // Rows respect the width.
    expect(lines.every((l) => l.text.length <= 12)).toBe(true);
  });

  test("a word wider than the row is hard-broken, not dropped", () => {
    const lines = wrapPromptLines("supercalifragilistic", 8);
    expect(lines.map((l) => l.text).join("")).toBe("supercalifragilistic");
    expect(lines.every((l) => l.text.length <= 8)).toBe(true);
  });

  test("the window opens over the menu with the text and its title", () => {
    const screen = renderScreen(
      editorWith({ text: "plan first, then type", caret: 21, anchor: 0, scroll: 0 }),
    );
    const text = screen.lines.map(strip).join("\n");
    expect(text).toContain("system prompt");
    expect(text).toContain("plan first, then type");
    // The menu underneath is hidden while the editor owns the screen.
    expect(text).not.toContain("System prompt");
  });

  test("the pre-selection paints an inverse bar over the text", () => {
    const screen = renderScreen(
      editorWith({ text: "select all of me", caret: 16, anchor: 0, scroll: 0 }),
    );
    // Raw (unstripped) rows must carry the reverse-video sequence.
    expect(screen.lines.some((l) => l.includes("\x1b[7m"))).toBe(true);
  });

  test("the right border lines up with the corners on every row", () => {
    // The reported bug: content rows were one cell narrower than the
    // border rows, so their │ sat a column left of the ┐/┘ corners.
    const screen = renderScreen(
      editorWith({ text: "alignment check", caret: 0, anchor: null, scroll: 0 }),
    );
    const rows = screen.lines.map(strip);
    const corner = rows.find((l) => l.includes("┌"))!.indexOf("┐");
    expect(corner).toBeGreaterThan(0);
    const content = rows.find((l) => strip(l).includes("alignment check"))!;
    expect(content.lastIndexOf("│")).toBe(corner);
    const bottom = rows.find((l) => l.includes("└"))!;
    expect(bottom.indexOf("┘")).toBe(corner);
    // Every border row spans the same columns.
    for (const l of rows.filter((l) => l.includes("│"))) {
      expect(l.lastIndexOf("│")).toBe(corner);
    }
  });

  test("wrapped whitespace cannot push the right border out of alignment", () => {
    const text = "one two three four five six seven eight nine ten ".repeat(4);
    expect(wrapPromptLines(text, 12).every((line) => line.text.length <= 12)).toBe(true);
    const screen = renderScreen(
      editorWith({ text, caret: 0, anchor: null, scroll: 0 }),
    );
    const rows = screen.lines.map(strip);
    const corner = rows.find((line) => line.includes("┌"))!.indexOf("┐");
    for (const line of rows.filter((line) => line.includes("│"))) {
      expect(line.lastIndexOf("│")).toBe(corner);
    }
  });

  test("a caret-only state paints no selection", () => {
    const screen = renderScreen(
      editorWith({ text: "no selection here", caret: 4, anchor: null, scroll: 0 }),
    );
    // Only the editor's own text row: the header's active tab is inverted
    // too, so a screen-wide scan would false-positive.
    const row = screen.lines.find((l) => strip(l).includes("no selection here"))!;
    expect(row).not.toContain("\x1b[7m");
  });

  test("compaction instructions editor carries its own title", () => {
    const screen = renderScreen({
      ...menuWith([
        {
          name: "Compaction",
          fields: [
            { key: "compactInstructions", label: "Compact instr", value: "old guidance" },
          ],
        },
      ]),
      promptEdit: {
        text: "new guidance",
        caret: 12,
        anchor: 0,
        scroll: 0,
        purpose: "compactInstructions",
        title: "compaction instructions",
      },
    });
    const text = screen.lines.map(strip).join("\n");
    expect(text).toContain("compaction instructions");
    expect(text).toContain("new guidance");
    // The menu underneath is hidden while the editor owns the screen.
    expect(text).not.toContain("Compact instr");
  });
});
