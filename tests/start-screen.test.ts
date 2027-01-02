import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import { renderScreen } from "../src/ui";

const strip = (value: string) => value.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const base = {
  cols: 100,
  rows: 30,
  config: loadConfig(),
  entries: [],
  input: "",
  cursor: 0,
  speed: null,
  usedTokens: 0,
  streaming: false,
  scrollOffset: 0,
  queueCount: 0,
  confirm: null,
  filePopup: null,
  suggestions: null,
  menu: null,
} as any;

describe("start screen and persona wizard", () => {
  test("the fresh launch offers code and chat modes", () => {
    const screen = renderScreen({ ...base, startScreen: true, startScreenIndex: 1 });
    const plain = screen.lines.map(strip).join("\n");
    expect(plain).toContain("choose a mode");
    expect(plain).toContain("1. Code mode");
    expect(plain).toContain("2. Chat mode");
    expect(screen.clickRegions.some((region) => region.startScreenChoice === 1)).toBe(true);
  });

  test("centers a block wordmark over an input-background menu", () => {
    const screen = renderScreen({ ...base, startScreen: true });
    const plain = screen.lines.map(strip);
    const art = plain.find((line) => line.includes("▖"));
    expect(art).toBeDefined();
    expect(art?.trim()).toMatch(/^[▘▝▖▗▀▄▌▐▚▞▛▜▙▟█ ]+$/);

    const region = screen.clickRegions.find((region) => region.startScreenChoice === 1);
    expect(region).toBeDefined();
    const choice = plain[(region?.start ?? 1) - 1];
    expect(choice?.indexOf("2. Chat mode") ?? -1).toBeGreaterThan(0);
    expect(screen.lines.some((line) => line.includes("\x1b[48;5;236m"))).toBe(true);
  });

  test("a new /nick name opens the guided archetype step", () => {
    const screen = renderScreen({
      ...base,
      startScreen: false,
      personaWizard: { name: "New persona", step: "archetype", archetype: "sage", soul: "" },
    });
    const plain = screen.lines.map(strip).join("\n");
    expect(plain).toContain("new persona · New persona");
    expect(plain).toContain("Step 1 of 3");
    expect(plain).toContain("Sage");
    // Same panel as /persona, but the ascii stays at program start.
    expect(plain).not.toContain("▖▀▀▀");
  });

  test("typing / shows the command picker above the startup input", () => {
    const screen = renderScreen({
      ...base,
      startScreen: true,
      input: "/",
      cursor: 1,
      slashPopup: { query: "", matches: ["help", "quit"], index: 0 },
    });
    const plain = screen.lines.map(strip).join("\n");
    expect(plain).toContain("commands");
    expect(plain).toContain("▸ help");
    expect(screen.clickRegions.some((region) => region.slashIndex === 1)).toBe(true);
  });
});
