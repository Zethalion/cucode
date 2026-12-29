import { describe, expect, test } from "bun:test";
import { renderHeaderTabs, tabWindow, type TabInfo } from "../src/ui";
import { displayWidth } from "../src/text";

const session = (label: string, index: number): TabInfo => ({
  kind: "session",
  label,
  index,
  active: false,
  streaming: false,
});

describe("header tab strip", () => {
  test("a session tab with running background jobs advertises them", () => {
    const busy: TabInfo = { ...session("build", 0), jobs: 2 };
    const idle = session("chat", 1);
    const { line } = renderHeaderTabs([busy, idle], 100);
    const plain = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    expect(plain).toContain("build·$2");
    // The busy tab's mark is an activity spinner, the idle tab's stays "o".
    expect(plain).toMatch(/[⠁-⣿] build·\$2/);
    expect(plain).toContain("o chat ×");
  });

  test("a finished shell subtask tab stays in the strip with a static $ mark", () => {
    const running: TabInfo = {
      kind: "shell", label: "bun test", jobId: 1, owner: 0, active: false, streaming: true,
    };
    const done: TabInfo = {
      kind: "shell", label: "sleep 3", jobId: 2, owner: 0, active: false, streaming: false,
    };
    const { line } = renderHeaderTabs([session("chat", 0), running, done], 100);
    const plain = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    // Finished jobs keep their tab (closeable with ×) but stop spinning.
    expect(plain).toContain("$ sleep 3 ×");
    expect(plain).toMatch(/[⠁-⣿] bun test/);
  });

  test("fits: no arrows, bold + button right of the tabs", () => {
    const { line, regions } = renderHeaderTabs([session("first", 0), session("second", 1)], 100);
    const actions = regions.map((r) => r.action).filter(Boolean);
    expect(actions).toEqual(["config", "new"]);
    expect(line).toContain("\x1b[1m +");
    expect(line).not.toContain("◀");
    expect(line).not.toContain("▶");
  });

  test("unfocused tabs sit on the input box background, the active one inverts", () => {
    const active: TabInfo = { ...session("now", 0), active: true };
    const { line } = renderHeaderTabs([active, session("rest", 1)], 100);
    // The active tab keeps the inverted block and its default-bg gap.
    expect(line).toMatch(/\x1b\[7mo now ×\x1b\[0m /);
    // Unfocused tabs: input box background (236) + the dim arrow gray, with
    // the gap after the × painted too so neighbouring tabs form one band.
    expect(line).toMatch(/\x1b\[48;5;236m\x1b\[38;5;244mo rest × \x1b\[0m/);
    // Same column math either way: the × of the second tab sits 5 + lw + 3
    // cells after the first tab's mark column.
    const closes = [...line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "")].reduce(
      (acc, ch, i) => (ch === "×" ? [...acc, i + 1] : acc),
      [] as number[],
    );
    expect(closes[1] - closes[0]).toBe(9);
  });

  test("the cucode wordmark is a config-menu button", () => {
    const { regions } = renderHeaderTabs([session("first", 0)], 100);
    const wordmark = regions.find((r) => r.action === "config")!;
    expect(wordmark.xStart).toBe(1);
    expect(wordmark.xEnd).toBe(6); // the six letters, not the trailing space
  });

  test("a stale scroll offset is ignored once the strip fits again", () => {
    // E.g. after closing tabs: everything fits, so all tabs show from 0.
    const few = [session("alpha", 0), session("beta", 1)];
    const win = tabWindow(few, 80, 5);
    expect(win.first).toBe(0);
    const { line } = renderHeaderTabs(few, 80, 5);
    expect(line).toContain("alpha");
    expect(line).toContain("beta");
  });

  test("overflow: 3-col arrows flank the tabs, input-box background", () => {
    const many = Array.from({ length: 8 }, (_, i) => session(`session number ${i}`, i));
    const { line, regions } = renderHeaderTabs(many, 80);
    expect(line).toContain("◀");
    expect(line).toContain("▶");
    // Arrows carry the input box background (236) and are 3 columns wide.
    const left = regions.find((r) => r.action === "left")!;
    expect(left.xEnd - left.xStart).toBe(2);
    expect(line).toContain("\x1b[48;5;236m");
    // Left arrow is dim at scroll 0 (nowhere to scroll), right is bright.
    expect(line).toMatch(/48;5;236m\x1b\[38;5;244m ◀/);
    expect(line).toMatch(/48;5;236m\x1b\[97m ▶/);
    // The strip never exceeds the width.
    expect(line.replace(/\x1b\[[0-9;]*m/g, "").length).toBeLessThanOrEqual(80);
  });

  test("overflow: ▶ is pinned to the rightmost screen columns, left of +", () => {
    const many = Array.from({ length: 8 }, (_, i) => session(`session number ${i}`, i));
    const cols = 80;
    const { line, regions } = renderHeaderTabs(many, cols);
    const plain = line.replace(/\x1b\[[0-9;]*m/g, "");
    // The whole row, including the arrow button, exactly fills the screen.
    expect(plain.length).toBe(cols);
    // The 3-column ▶ button occupies the final three columns.
    const right = regions.find((r) => r.action === "right")!;
    expect(right.xStart).toBe(cols - 2);
    expect(right.xEnd).toBe(cols);
    expect(plain.endsWith(" ▶ ")).toBe(true);
    // "+" comes before the pinned arrow, so ▶ is the rightmost button.
    expect(plain.indexOf("◀")).toBeGreaterThan(-1);
    expect(plain.indexOf("+")).toBeGreaterThan(plain.indexOf("session"));
    expect(plain.indexOf("+")).toBeLessThan(plain.indexOf("▶"));
    expect(plain.indexOf("▶")).toBeGreaterThan(plain.indexOf("session"));
  });

  test("scrolling shifts the window and swaps the dimmed arrow", () => {
    const many = Array.from({ length: 8 }, (_, i) => session(`session number ${i}`, i));
    const at0 = renderHeaderTabs(many, 80, 0);
    const at3 = renderHeaderTabs(many, 80, 3);
    expect(at0.line).toContain("session number 0");
    expect(at0.line).not.toContain("session number 7");
    expect(at3.line).toContain("session number 3");
    // Scrolled right: the left arrow lights up.
    expect(at3.line).toMatch(/48;5;236m\x1b\[97m ◀/);
  });

  test("a subagent worker tab is a yellow band with a w/spinner mark", () => {
    const running: TabInfo = {
      kind: "worker", label: "survey the batch", workerId: 1, owner: 0, active: false, streaming: true,
    };
    const done: TabInfo = {
      kind: "worker", label: "survey the batch", workerId: 2, owner: 0, active: false, streaming: false,
    };
    const { line, regions } = renderHeaderTabs([session("chat", 0), running, done], 120);
    const plain = line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
    // Yellow (226) band, dark glyph; running spins, finished sits still.
    expect(line).toContain("\x1b[48;5;226m");
    expect(plain).toContain("w survey the batch ×");
    expect(plain).toMatch(/[⠁-⣿] survey the batch/);
    // Body and × regions use the same column math as shell tabs (lw + 5).
    const body = regions.find((r) => r.tab?.workerId === 2 && !r.close)!;
    const close = regions.find((r) => r.tab?.workerId === 2 && r.close)!;
    expect(close.xStart - body.xStart).toBe(displayWidth("survey the batch") + 3);
  });

  test("the active worker tab stays yellow (bold black), never inverts away", () => {
    const active: TabInfo = {
      kind: "worker", label: "read the repo", workerId: 1, owner: 0, active: true, streaming: false,
    };
    const { line } = renderHeaderTabs([active], 100);
    expect(line).toMatch(/\x1b\[1m\x1b\[48;5;226m\x1b\[38;5;16mw read the repo ×/);
    // No inverse video on the worker band: the colour is the signal.
    const workerPart = line.slice(line.indexOf("\x1b[48;5;226m"));
    expect(workerPart.split("\x1b[0m")[0]).not.toContain("[7m");
  });

  test("tabWindow keeps the first tab visible and reports overflow", () => {
    const few = [session("a", 0), session("b", 1)];
    expect(tabWindow(few, 80, 0)).toEqual({ first: 0, last: 1, overflow: false });
    const many = Array.from({ length: 10 }, (_, i) => session(`tab ${i}`, i));
    const win = tabWindow(many, 60, 0);
    expect(win.overflow).toBe(true);
    expect(win.first).toBe(0);
    expect(win.last).toBeLessThan(many.length - 1);
    // Scroll clamps to the last tab, which is then always shown alone.
    const far = tabWindow(many, 60, 99);
    expect(far.first).toBe(9);
    expect(far.last).toBe(9);
  });
});
