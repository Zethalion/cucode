// Session auto-naming helpers: default-name detection and the prompt-cut
// fallback title must be deterministic and safe for the picker.
import { test, expect } from "bun:test";
import { heuristicTitle, isDefaultSessionName, titleExcerpt } from "../src/session";

test("generated timestamp names are detected as default", () => {
  expect(isDefaultSessionName("session 2026-12-13T23:57:00.000Z")).toBe(true);
  expect(isDefaultSessionName("fix the spinner bug")).toBe(false);
  expect(isDefaultSessionName("session report")).toBe(false);
});

test("short prompts become the title verbatim", () => {
  expect(heuristicTitle("autoname sessions")).toBe("autoname sessions");
});

test("whitespace and code fences collapse", () => {
  expect(heuristicTitle("fix  this\n```\nlong code\n```\nplease")).toBe("fix this please");
});

test("long prompts cut at a word boundary within the budget", () => {
  const title = heuristicTitle("word ".repeat(30).trim());
  expect(title.length).toBeLessThanOrEqual(48);
  expect(title).not.toMatch(/\s$/);
  expect(title.split(" ").length).toBeGreaterThan(5);
});

test("empty prompts yield an empty title", () => {
  expect(heuristicTitle("   \n\t ")).toBe("");
});

test("titleExcerpt keeps the last N exchanges, oldest first", () => {
  const msgs = (n: number) =>
    Array.from({ length: n }, (_, i) => [
      { role: "user" as const, content: `q${i}` },
      { role: "assistant" as const, content: `a${i}` },
    ]).flat();
  const out = titleExcerpt(msgs(30), 20);
  const lines = out.split("\n");
  expect(lines.length).toBe(40); // 20 exchanges x 2 turns
  expect(lines[0]).toBe("user: q10"); // the first 10 exchanges fell off
  expect(lines[lines.length - 1]).toBe("assistant: a29");
});

test("titleExcerpt folds whitespace, clips long turns, and skips the system prompt", () => {
  const out = titleExcerpt([
    { role: "system", content: "invisible" },
    { role: "user", content: "line one\nline   two" },
    { role: "assistant", content: `r${"x".repeat(400)}` },
  ]);
  expect(out).not.toContain("invisible");
  expect(out).toContain("user: line one line two");
  expect(out.split("assistant: ")[1].length).toBe(160);
});

test("titleExcerpt caps total size and keeps the NEWEST exchanges", () => {
  const msgs = Array.from({ length: 40 }, (_, i) => ({
    role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
    content: `T${i} ${"filler ".repeat(30)}`,
  }));
  const out = titleExcerpt(msgs, 20);
  expect(out.length).toBeLessThanOrEqual(4000);
  expect(out).toContain("T39 filler"); // newest turn survived (marker up front)
  expect(out).not.toContain("T0 filler"); // oldest turns were dropped
});
