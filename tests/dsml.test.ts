import { expect, test } from "bun:test";
import { DSMLStreamFilter, extractDSMLToolCalls, hasDSML, stripDSML } from "../src/dsml";

test("detects and strips standard DSML tags", () => {
  const result = stripDSML('hello <|DSML|> world');
  expect(result.detected).toBe(true);
  expect(result.tags).toBe(1);
  expect(result.text).toBe("hello  world");
});

test("detects spaced and fullwidth variants", () => {
  expect(stripDSML('a < | DSML | > b').tags).toBe(1);
  expect(stripDSML('a <｜DSML｜> b').tags).toBe(1);
  expect(hasDSML('a <｜DSML｜> b')).toBe(true);
});

test("strips function-call style tags", () => {
  const result = stripDSML('<|DSML|function_calls><|DSML|invoke name="x">body</|DSML|invoke>');
  expect(result.tags).toBe(3);
  expect(result.text).toBe("body");
});

test("leaves normal angle brackets alone", () => {
  expect(hasDSML("a < b > c")).toBe(false);
  expect(stripDSML("a < b > c").text).toBe("a < b > c");
});

test("extracts DSML invoke blocks as structured tool calls", () => {
  const result = extractDSMLToolCalls(
    '<|DSML|function_calls><|DSML|invoke name="read_file"><|DSML|parameter name="path" string="true">src/main.ts</|DSML|parameter></|DSML|invoke></|DSML|function_calls>',
  );
  expect(result.toolCalls).toHaveLength(1);
  expect(result.toolCalls[0].name).toBe("read_file");
  expect(result.toolCalls[0].arguments).toBe('{"path":"src/main.ts"}');
  expect(result.text).not.toContain("DSML");
});

test("stream filter keeps split tags out of the output", () => {
  const filter = new DSMLStreamFilter();
  expect(filter.feed("hello <|DS")).toBe("hello ");
  expect(filter.feed("ML|> world")).toBe(" world");
  expect(filter.flush().text).toBe("hello  world");
});
