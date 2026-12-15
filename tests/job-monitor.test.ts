import { describe, expect, test } from "bun:test";
import { loadConfig } from "../src/config";
import {
  renderScreen,
  shellCommandSummary,
  shellJobLabel,
  type ScreenState,
} from "../src/ui";

const config = loadConfig();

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
  queued: null,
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

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

describe("background job monitor strip", () => {
  test("shows id, command, elapsed and live tail above the input", () => {
    const screen = renderScreen({
      ...base,
      activeJobs: 1,
      jobs: [{ id: 7, command: "bun test --watch", tail: "PASS 12 tests", elapsedS: 42 }],
    });
    const text = screen.lines.map(strip).join("\n");
    expect(text).toContain("$ shell 7");
    expect(text).toContain("bun test --watch");
    expect(text).toContain("42s");
    expect(text).toContain("↳ PASS 12 tests");
  });

  test("finished jobs stay on the strip, green with a frozen done time", () => {
    const screen = renderScreen({
      ...base,
      jobs: [{ id: 9, command: "bun test", tail: "ALL GREEN", elapsedS: 12, done: true }],
    });
    expect(screen.lines.join("\n")).toContain("\x1b[92m$ shell 9");
    const text = screen.lines.map(strip).join("\n");
    expect(text).toContain("done 12s");
    expect(text).toContain("↳ ALL GREEN");
  });

  test("no strip when no jobs run", () => {
    const screen = renderScreen(base);
    expect(screen.lines.map(strip).join("\n")).not.toContain("$ shell");
  });

  test("many jobs collapse to the three newest plus a count", () => {
    const screen = renderScreen({
      ...base,
      activeJobs: 5,
      jobs: Array.from({ length: 5 }, (_, i) => ({
        id: i,
        command: `cmd${i}`,
        tail: `out${i}`,
        elapsedS: i,
      })),
    });
    const text = screen.lines.map(strip).join("\n");
    // A long session would otherwise be pinned to its first three jobs.
    expect(text).toContain("… +2 earlier jobs");
    expect(text).toContain("$ shell 4");
    expect(text).toContain("out4");
    expect(text).not.toContain("$ shell 0");
    expect(text).not.toContain("out0");
  });

  test("finished jobs offer a one-click sweep", () => {
    const screen = renderScreen({
      ...base,
      jobs: [
        { id: 1, command: "sleep 1", tail: "", elapsedS: 1, done: true },
        { id: 2, command: "bun test", tail: "PASS", elapsedS: 3 },
        { id: 3, command: "bun run build", tail: "built", elapsedS: 2, done: true },
      ],
    });
    const text = screen.lines.map(strip).join("\n");
    expect(text).toContain("[ clear 2 completed ]");
    const region = screen.clickRegions.find((r) => r.jobClear);
    expect(region).toBeDefined();
    // The chip sits on the strip's first row, above the job lines.
    expect(region!.start).toBe(region!.end);
    expect(region!.xEnd).toBeGreaterThanOrEqual(region!.xStart!);
  });

  test("no sweep chip while every job still runs", () => {
    const screen = renderScreen({
      ...base,
      activeJobs: 1,
      jobs: [{ id: 1, command: "sleep 5", tail: "", elapsedS: 2 }],
    });
    const text = screen.lines.map(strip).join("\n");
    expect(text).not.toContain("clear");
    expect(screen.clickRegions.some((r) => r.jobClear)).toBe(false);
  });

  test("the strip costs the transcript rows, not the input box", () => {
    const idle = renderScreen(base);
    const busy = renderScreen({
      ...base,
      activeJobs: 1,
      jobs: [{ id: 1, command: "sleep 10", tail: "", elapsedS: 3 }],
    });
    // Same total line count; the input box lines still sit at the bottom.
    expect(busy.lines.length).toBe(idle.lines.length);
    // (last line = status, second-to-last = input box)
    const lastOf = (lines: string[]) => strip(lines[lines.length - 2] ?? "");
    expect(lastOf(busy.lines)).toContain("❯");
    // The strip line sits directly above the input box.
    expect(strip(busy.lines[busy.lines.length - 3])).toContain("$ shell 1");
  });
});

describe("shell job naming", () => {
  // The agent wraps every command in `cd <dir> && ...`, so the raw command
  // would label every subtask tab "cd /c/..." — useless next to each other.
  test("summary drops the cd chain and the output pipes", () => {
    expect(
      shellCommandSummary("cd /c/Apps/cucode && bun test tests/speed.test.ts 2>&1 | tail -5"),
    ).toBe("bun test tests/speed.test.ts");
    expect(shellCommandSummary("cd C:\\Apps\\cucode; git status")).toBe("git status");
  });

  test("label names the task, not the launcher", () => {
    expect(shellJobLabel("cd /c/Apps/cucode && bun test tests/speed.test.ts 2>&1 | tail -5")).toBe(
      "test speed.test",
    );
    expect(shellJobLabel("cd /c/Apps/cucode && bun run tmp/speedsession-smoke.ts")).toBe(
      "speedsession-smoke",
    );
    expect(shellJobLabel("cd /c/Apps/cucode && bun x tsc --noEmit 2>&1 | head -20")).toBe("tsc");
    expect(shellJobLabel("cd /c/Apps/cucode && git log --oneline -5")).toBe("log");
    expect(shellJobLabel("sleep 20; echo \"---\"")).toBe("sleep");
  });

  test("an unrecognisable command still gets a label", () => {
    expect(shellJobLabel("")).toBe("shell");
    // A bare directory change is about the directory itself: keep the path.
    expect(shellJobLabel("cd /tmp")).toBe("cd /tmp");
  });
});
