// Session auto-naming helpers: default-name detection and the prompt-cut
// fallback title must be deterministic and safe for the picker.
import { test, expect } from "bun:test";
import { heuristicTitle, isDefaultSessionName } from "../src/session";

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
