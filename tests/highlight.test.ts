// Syntax highlighting must color the right roles, never change the visible
// text, and follow the fence language for comment style.
import { test, expect } from "bun:test";
import { highlightCodeLine, langForPath } from "../src/highlight";
import { renderTranscript, type Entry } from "../src/ui";
import type { Config } from "../src/config";
import { displayWidth } from "../src/text";

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

test("keywords, strings, numbers, comments, and functions get distinct colors", () => {
  const line = highlightCodeLine('const x = greet("hi"); // done', "ts");
  expect(line).toContain("\x1b[35mconst"); // keyword magenta
  expect(line).toContain("\x1b[94mgreet"); // function bright blue
  expect(line).toContain('\x1b[33m"hi"'); // string yellow
  expect(line).toContain("\x1b[90m// done"); // comment dim
  expect(strip(line)).toBe('const x = greet("hi"); // done');
});

test("visible text and width are never altered", () => {
  const source = "for (let i = 0; i < 100; i++) sum += 0xFF;";
  const line = highlightCodeLine(source, "js");
  expect(strip(line)).toBe(source);
  expect(displayWidth(strip(line))).toBe(displayWidth(source));
});

test("comment style follows the language tag", () => {
  expect(highlightCodeLine("echo hi # greet", "bash")).toContain("\x1b[90m# greet");
  expect(highlightCodeLine("def f():  # note", "python")).toContain("\x1b[90m# note");
  // in JS a hash is not a comment
  expect(highlightCodeLine("const c = 1; // x # y", "js")).not.toContain("\x1b[90m#");
});

test("constants, types, and shell variables are recognized", () => {
  expect(highlightCodeLine("const p = new Person();", "ts")).toContain("\x1b[96mPerson"); // type
  expect(highlightCodeLine("return null;", "ts")).toContain("\x1b[95mnull"); // constant
  expect(highlightCodeLine("echo $HOME", "bash")).toContain("\x1b[36m$HOME"); // var cyan
});

test("keywords inside strings stay string-colored", () => {
  const line = highlightCodeLine('const s = "return the value";', "ts");
  expect(line).toContain('\x1b[33m"return the value"');
  expect(line).not.toContain("\x1b[35mreturn"); // no keyword bleed
});

test("plain text and unknown languages keep the green base", () => {
  const line = highlightCodeLine("just some prose", "weasel");
  expect(line.startsWith("\x1b[32m")).toBe(true);
  expect(strip(line)).toBe("just some prose");
});

test("langForPath maps extensions and known filenames", () => {
  expect(langForPath("src/main.ts")).toBe("ts");
  expect(langForPath("C:\\repo\\script.py")).toBe("python");
  expect(langForPath("Dockerfile")).toBe("dockerfile");
  expect(langForPath("README")).toBe("");
  expect(langForPath("data.weasel")).toBe("");
});

test("file-read boxes highlight using the entry's file path", () => {
  const config = { apiKey: "", showReasoning: true } as unknown as Config;
  const entries: Entry[] = [
    {
      kind: "tool",
      text: 'const x = greet("hi"); // done',
      fileRead: true,
      toolName: "read_file",
      filePath: "demo.ts",
      collapsed: false,
    },
  ];
  const lines = renderTranscript(entries, 80, config);
  expect(lines.some((l) => l.includes("\x1b[35mconst"))).toBe(true);
  expect(lines.some((l) => l.includes("\x1b[90m// done"))).toBe(true);
  const content = lines.find((l) => l.includes("greet"));
  expect(content).toBeDefined();
  expect(strip(content!)).toContain('const x = greet("hi"); // done');
  // The tool box is a band, not a lined frame: the accent bar and the box
  // background must survive highlighting.
  expect(content!).toContain("▍");
  expect(content!).toContain("\x1b[48;5;17m");
});

test("file-read boxes for unknown extensions stay plain green", () => {
  const config = { apiKey: "", showReasoning: true } as unknown as Config;
  const entries: Entry[] = [
    {
      kind: "tool",
      text: "hello world",
      fileRead: true,
      toolName: "read_file",
      filePath: "notes.weasel",
      collapsed: false,
    },
  ];
  const lines = renderTranscript(entries, 80, config);
  expect(lines.some((l) => l.includes("\x1b[32mhello world"))).toBe(true);
  expect(lines.some((l) => l.includes("\x1b[35m"))).toBe(false);
});
