import { describe, expect, test } from "bun:test";
import { foldLeakedThinking } from "../src/api";

describe("foldLeakedThinking", () => {
  test("clean prose passes through untouched", () => {
    const r = foldLeakedThinking("all good here\nsecond line", "prior thought");
    expect(r).toEqual({ content: "all good here\nsecond line", reasoning: "prior thought" });
  });
  test("inline mentions of the marker are never treated as leaks", () => {
    const r = foldLeakedThinking("I wrote [reasoning] by accident", "");
    expect(r.content).toBe("I wrote [reasoning] by accident");
    expect(r.reasoning).toBe("");
  });
  test("a trailing leak joins the think channel, closed by an end marker", () => {
    const r = foldLeakedThinking(
      "the visible answer\n[reasoning]\nsecond thought line\nand more",
      "first thought",
    );
    expect(r.content).toBe("the visible answer");
    expect(r.reasoning).toBe("first thought\n\nsecond thought line\nand more\n[/reasoning]");
  });
  test("out-loud prose resuming after an explicit close stays visible", () => {
    const r = foldLeakedThinking(
      "[reasoning]\nsome monologue\n[/reasoning]\nthe real answer",
      "",
    );
    expect(r.content).toBe("the real answer");
    expect(r.reasoning).toBe("some monologue\n[/reasoning]");
  });
  test("a turn that is only leaked thinking yields a closed think entry", () => {
    const r = foldLeakedThinking("[reasoning]\nquiet pondering\n</s>", "");
    expect(r.content).toBe("");
    expect(r.reasoning).toBe("quiet pondering\n[/reasoning]");
  });
  test("a bare stop token is dropped, not folded", () => {
    const r = foldLeakedThinking("plain answer\n</s>", "");
    expect(r.content).toBe("plain answer");
    expect(r.reasoning).toBe("");
  });
});
