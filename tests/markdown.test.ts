import { test, expect } from "bun:test";
import { renderTranscript, type Entry } from "../src/ui";
import type { Config } from "../src/config";

const config = { apiKey: "", showReasoning: true } as Config;

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

function render(text: string, width = 80): string[] {
  const entries: Entry[] = [{ kind: "assistant", text }];
  return renderTranscript(entries, width, config);
}

test("bold and italic render with ANSI codes", () => {
  const lines = render("a **bold** and *italic* word");
  expect(lines[0]).toContain("\x1b[1mbold\x1b[22m");
  expect(lines[0]).toContain("\x1b[3mitalic\x1b[23m");
});

test("headings render bold and colored", () => {
  const lines = render("## Section Title");
  expect(lines[0]).toContain("\x1b[1;96m");
  expect(strip(lines[0])).toContain("Section Title");
});

test("inline code renders in color", () => {
  const lines = render("run `bun test` now");
  expect(lines[0]).toContain("\x1b[33mbun test\x1b[0m");
});

test("fenced code blocks render colored and drop fences", () => {
  const lines = render("```ts\nconst x = 1;\n```");
  expect(lines.some((l) => l.includes("\x1b[32mconst x = 1;"))).toBe(true);
  expect(lines.some((l) => strip(l).includes("```"))).toBe(false);
});

test("lists render colored bullets and keep numbering", () => {
  const bullet = render("- first item");
  expect(bullet[0]).toContain("\x1b[93m•");
  const numbered = render("3. third item");
  expect(strip(numbered[0])).toContain("3.");
});

test("links render underlined text with dim url", () => {
  const lines = render("see [bun](https://bun.sh) docs");
  expect(lines[0]).toContain("\x1b[4;94mbun\x1b[0m");
  expect(lines[0]).toContain("\x1b[90m(https://bun.sh)");
});

test("snake_case words are not italicized", () => {
  const lines = render("read src/main_file.ts and some_var_name");
  expect(lines[0]).not.toContain("\x1b[3m");
});

test("styled lines wrap to the visible width", () => {
  const long = "**" + "word ".repeat(40).trim() + "** tail";
  const lines = render(long, 40);
  for (const line of lines) {
    expect(strip(line).length).toBeLessThanOrEqual(40);
  }
  expect(lines.length).toBeGreaterThan(1);
});
