import { expect, test } from "bun:test";
import {
  charWidth,
  clusterWidth,
  displayWidth,
  graphemeClusters,
  nextCluster,
  prevCluster,
  setAmbiguousWide,
  snapToCluster,
  stripControls,
} from "../src/text";

test("charWidth: narrow, wide, and zero-width characters", () => {
  expect(charWidth("a")).toBe(1);
  expect(charWidth("é")).toBe(1); // precomposed
  expect(charWidth("你")).toBe(2); // CJK
  expect(charWidth("🚀")).toBe(2); // astral emoji
  expect(charWidth("\u0301")).toBe(0); // combining acute
  expect(charWidth("\u200D")).toBe(0); // ZWJ
  expect(charWidth("")).toBe(0);
});

test("displayWidth counts columns, not code units", () => {
  expect(displayWidth("hello")).toBe(5);
  expect(displayWidth('héllo "world" 🚀')).toBe(16);
  expect(displayWidth("你好")).toBe(4);
  expect(displayWidth("é")).toBe(1); // e + combining acute = one cell
  expect(displayWidth("👨‍👩‍👧")).toBe(2); // ZWJ family = one wide cell
  expect(displayWidth("🇫🇷")).toBe(2); // regional-indicator pair = one flag
});

test("graphemeClusters keeps pairs, flags, families, and accents whole", () => {
  expect(graphemeClusters("🚀").length).toBe(1);
  expect(graphemeClusters("👨‍👩‍👧").length).toBe(1);
  expect(graphemeClusters("é").length).toBe(1);
  expect(graphemeClusters("🇫🇷").length).toBe(1);
  const clusters = graphemeClusters("a🚀b");
  expect(clusters.map((c) => [c.start, c.end])).toEqual([[0, 1], [1, 3], [3, 4]]);
});

test("clusterWidth uses the base character", () => {
  expect(clusterWidth("é")).toBe(1);
  expect(clusterWidth("👨‍👩‍👧")).toBe(2);
  expect(clusterWidth("")).toBe(0);
});

test("stepping never splits a surrogate pair", () => {
  const text = "a🚀b"; // a=0, 🚀=1..2, b=3
  expect(nextCluster(text, 0)).toBe(1);
  expect(nextCluster(text, 1)).toBe(3); // pair start jumps the whole pair
  expect(nextCluster(text, 2)).toBe(3); // mid-pair snaps right
  expect(nextCluster(text, 3)).toBe(4); // steps over "b"
  expect(nextCluster(text, 4)).toBe(4); // at end: no move
  expect(prevCluster(text, 3)).toBe(1); // backspace deletes the pair whole
  expect(prevCluster(text, 2)).toBe(1); // mid-pair snaps left
  expect(prevCluster(text, 1)).toBe(0);
  expect(prevCluster(text, 0)).toBe(0); // at start: no move
});

test("ZWJ family deletes as one character", () => {
  const family = "👨‍👩‍👧";
  expect(prevCluster(family, family.length)).toBe(0);
  expect(nextCluster(family, 0)).toBe(family.length);
});

test("combining accent deletes with its base", () => {
  const accented = "é"; // e + combining acute
  expect(prevCluster(accented, accented.length)).toBe(0);
});

test("snapToCluster only moves mid-cluster cursors", () => {
  const text = "a🚀b";
  expect(snapToCluster(text, 2)).toBe(3); // inside the pair -> its end
  expect(snapToCluster(text, 1)).toBe(1); // boundary stays put
  expect(snapToCluster(text, 0)).toBe(0);
  expect(snapToCluster(text, text.length)).toBe(text.length);
});

test("empty text steps are no-ops", () => {
  expect(prevCluster("", 0)).toBe(0);
  expect(nextCluster("", 0)).toBe(0);
  expect(snapToCluster("", 0)).toBe(0);
  expect(displayWidth("")).toBe(0);
});

test("ambiguousWide knob doubles ambiguous characters", () => {
  setAmbiguousWide(true);
  try {
    expect(charWidth("±")).toBe(2);
    expect(charWidth("…")).toBe(2);
    expect(charWidth("①")).toBe(2);
    expect(charWidth("→")).toBe(2);
    expect(displayWidth("±1")).toBe(3);
    // cucode's own chrome stays single-width either way
    expect(charWidth("│")).toBe(1);
    expect(charWidth("─")).toBe(1);
    expect(charWidth("█")).toBe(1);
  } finally {
    setAmbiguousWide(false);
  }
  expect(charWidth("±")).toBe(1);
  expect(charWidth("…")).toBe(1);
});

test("stripControls removes bells and stray escapes but keeps tab and newline", () => {
  expect(stripControls("done\x07!")).toBe("done!");
  expect(stripControls("a\x00b\x1bc\x7fd")).toBe("abcd");
  expect(stripControls("keep\ttab\nand\x0anewline")).toBe("keep\ttab\nand\nnewline");
  expect(stripControls("no \r carriage")).toBe("no  carriage");
});
