import { describe, expect, test } from "bun:test";
import { displayToolArguments, formatToolCall } from "../src/ui";

// Tool call lines in the transcript show the call's JSON arguments. JSON
// escapes newlines inside string values as the two characters \n; the display
// helper must turn those into real line breaks while leaving values that
// genuinely contain a backslash-n sequence alone.
describe("displayToolArguments", () => {
  test("unescapes \\n into real newlines", () => {
    const raw = '{"path":"a.txt","content":"line1\\nline2\\n"}';
    const out = displayToolArguments(raw);
    expect(out).toContain("line1\nline2\n");
    expect(out).not.toContain("\\n");
  });

  test("collapses \\r\\n and lone \\r to a single newline", () => {
    expect(displayToolArguments('{"command":"a\\r\\nb"}')).toBe('{"command":"a\nb"}');
    expect(displayToolArguments('{"command":"a\\rb"}')).toBe('{"command":"a\nb"}');
  });

  test("keeps literal backslash-n values as \\n, not a line break", () => {
    // The JSON value is the three characters a\nb (backslash + n typed in the file).
    const raw = '{"content":"a\\\\nb"}';
    const out = displayToolArguments(raw);
    expect(out).toBe('{"content":"a\\nb"}');
    expect(out.split("\n")).toHaveLength(1);
  });

  test("leaves unrelated escapes untouched", () => {
    const raw = '{"cmd":"echo \\t x \\u0041"}';
    expect(displayToolArguments(raw)).toBe(raw);
  });

  test("empty or plain args pass through", () => {
    expect(displayToolArguments("{}")).toBe("{}");
    expect(displayToolArguments("")).toBe("");
  });
});

describe("formatToolCall", () => {
  test("prints key=value pairs with plain string values", () => {
    const out = formatToolCall("read_file", '{"path":"src/main.ts","limit":50}');
    expect(out).toBe('read_file(path="src/main.ts", limit=50)');
  });

  test("string values keep real newlines, no JSON escape noise", () => {
    const out = formatToolCall("write_file", '{"content":"a\\nb"}');
    expect(out).toBe('write_file(content="a\nb")');
  });

  test("empty args render as bare name()", () => {
    expect(formatToolCall("list_dir", "{}")).toBe("list_dir()");
    expect(formatToolCall("list_dir", "")).toBe("list_dir()");
  });

  test("nested values fall back to compact JSON", () => {
    const out = formatToolCall("grep", '{"paths":["a","b"],"flags":null}');
    expect(out).toBe('grep(paths=["a","b"], flags=null)');
  });

  test("malformed JSON falls back to unescaped raw args", () => {
    const out = formatToolCall("shell", '{"command":"echo a\\nb');
    expect(out).toBe('shell({"command":"echo a\nb)');
  });
});
