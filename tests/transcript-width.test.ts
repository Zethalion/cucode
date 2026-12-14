// Transcript and label measurement must count display columns, not code
// units: CJK occupies two columns per character, emoji must never be split.
import { test, expect } from "bun:test";
import { renderTranscript, truncatePlain, type Entry } from "../src/ui";
import { displayWidth, setAmbiguousWide } from "../src/text";
import type { Config } from "../src/config";

const config = { apiKey: "", showReasoning: true } as Config;
const strip = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDFFF])[\uDC00-\uDFFF]/;

function render(text: string, width: number): string[] {
  const entries: Entry[] = [{ kind: "assistant", text }];
  return renderTranscript(entries, width, config);
}

test("truncatePlain counts display columns", () => {
  expect(truncatePlain("hello", 10)).toBe("hello");
  expect(truncatePlain("hello", 5)).toBe("hello");
  expect(truncatePlain("hello", 4)).toBe("hel…");
  expect(truncatePlain("你好世界", 5)).toBe("你好…"); // 4 cols + ellipsis
  expect(truncatePlain("🚀🚀🚀", 4)).toBe("🚀…");
  expect(displayWidth(truncatePlain("你好世界", 5))).toBeLessThanOrEqual(5);
});

test("truncatePlain never cuts a grapheme cluster", () => {
  const accented = "ééé"; // three base+accent clusters
  const cut = truncatePlain(accented, 2);
  expect(cut).toBe("é…");
  expect(LONE_SURROGATE.test(cut)).toBe(false);
});

test("truncatePlain reserves the ellipsis's own width", () => {
  setAmbiguousWide(true);
  try {
    const cut = truncatePlain("±±±±", 4); // ellipsis counts 2 when on
    expect(cut).toBe("±…");
    expect(displayWidth(cut)).toBeLessThanOrEqual(4);
  } finally {
    setAmbiguousWide(false);
  }
});

test("CJK transcript wraps at display columns, not code units", () => {
  const text = "你好世界".repeat(10); // 40 chars, 80 columns
  const lines = render(text, 21);
  for (const line of lines) {
    expect(displayWidth(strip(line))).toBeLessThanOrEqual(21);
  }
  const kept = lines.join("").split("").filter((ch) => ch === "你").length;
  expect(kept).toBe(10); // nothing dropped or split
});

test("emoji runs wrap whole and never leave orphan halves", () => {
  const lines = render("🚀".repeat(30), 21);
  for (const line of lines) {
    expect(displayWidth(strip(line))).toBeLessThanOrEqual(21);
    expect(LONE_SURROGATE.test(line)).toBe(false);
  }
  const kept = lines.join("").split("🚀").length - 1;
  expect(kept).toBe(30);
});

test("styled content still fits the requested width", () => {
  const lines = render("**粗体测试** 和 `代码块` 混排中文", 20);
  for (const line of lines) {
    expect(displayWidth(strip(line))).toBeLessThanOrEqual(20);
  }
});
