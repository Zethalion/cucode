import { expect, test } from "bun:test";
import { hasDSML, stripDSML } from "../src/dsml";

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
