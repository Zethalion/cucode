import { test, expect } from "bun:test";
import { renderTranscript, spinnerFrame, type Entry } from "../src/ui";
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

test("a code span inside bold renders as bold code, not bold backticks", () => {
  // The shape every changelog writes: **`commit`**. A renderer that stops at the
  // outer pair shows the backticks and loses the code colour.
  const line = render("ship **`f592cee0`** now")[0];
  expect(strip(line)).not.toContain("`");
  expect(line).toContain("\x1b[33mf592cee0\x1b[0m");
  expect(line).toContain("\x1b[1m");
  expect(strip(line)).toContain("f592cee0 now");
});

test("nested markers leave the plain text after them unstyled", () => {
  const line = render("**`code`** then **bold** then plain")[0];
  expect(strip(line)).not.toMatch(/\*\*|`/);
  // Nesting re-arms the outer style after each inner RESET on purpose, so
  // counting escapes proves nothing: SGR 22 clears bold however many times it
  // was set. Replay the row as a terminal would and ask what is actually on.
  const boldAt = (text: string): boolean => {
    let on = false;
    for (const match of text.matchAll(/\x1b\[([0-9;]*)m/g)) {
      for (const code of (match[1] || "0").split(";")) {
        if (code === "1") on = true;
        else if (code === "22" || code === "0") on = false;
      }
    }
    return on;
  };
  const at = line.indexOf("plain");
  expect(at).toBeGreaterThan(-1);
  expect(boldAt(line.slice(0, at))).toBe(false);
  expect(boldAt(line)).toBe(false);
  expect(line.endsWith("\x1b[0m")).toBe(true);
});

test("italic nested in bold stays nested rather than literal", () => {
  const line = render("**bold _italic_** tail")[0];
  expect(strip(line)).not.toContain("_");
  expect(line).toContain("\x1b[3mitalic\x1b[23m");
  expect(strip(line)).toContain("bold italic tail");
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
  expect(lines.some((l) => l.includes("\x1b[35mconst"))).toBe(true); // keyword magenta
  expect(lines.some((l) => l.includes("\x1b[32m"))).toBe(true); // green base kept
  expect(lines.some((l) => strip(l).includes("const x = 1;"))).toBe(true);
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

test("markdown tables render as framed aligned columns", () => {
  const lines = render("| Name | Value |\n|------|-------|\n| alpha | 1 |");
  const text = lines.map(strip).join("\n");
  expect(text).toContain("┌"); // top border (was missing once)
  expect(text).toContain("┬");
  expect(text).toContain("│ Name  │ Value │"); // header padded to widest cell
  expect(text).toContain("├");
  expect(text).toContain("┼");
  expect(text).toContain("│ alpha │ 1     │"); // body rows share column widths
  expect(text).toContain("└");
  expect(text).toContain("┴");
});

test("table alignment follows the separator row", () => {
  const lines = render("| num | center |\n|--:|:-:|\n| 5 | x |");
  const text = lines.map(strip).join("\n");
  expect(text).toContain("│   5 │"); // right-aligned
  expect(text).toContain("   x   "); // center-aligned
});

test("wide tables shrink to the content width", () => {
  const src =
    `| ${"x".repeat(60)} | ${"y".repeat(60)} |\n|---|---|\n| a | b |`;
  const lines = render(src, 40);
  const text = lines.map(strip).join("\n");
  expect(text).toContain("│"); // still rendered as a table
  for (const line of lines) {
    expect(strip(line).length).toBeLessThanOrEqual(40);
  }
});

test("prose with a stray pipe is not treated as a table", () => {
  const lines = render("a | b and then some text");
  expect(strip(lines.join("\n"))).toContain("a | b and then some text");
});

test("status spinner frame advances over time", () => {
  expect(spinnerFrame(0)).not.toBe(spinnerFrame(120));
});
