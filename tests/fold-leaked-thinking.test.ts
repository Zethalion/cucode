import { describe, expect, test } from "bun:test";
import { foldLeakedThinking } from "../src/api";

// The fold re-routes a second thinking pass that some local templates leak
// into the visible channel between [reasoning] markers. Two contracts, pinned
// here: the genuine monologue moves to the think section while everything
// said out loud stays visible, and the markers themselves - channel wiring,
// not content - never survive into either section, in any spelling.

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
  test("a trailing leak joins the think channel, marker-free", () => {
    const r = foldLeakedThinking(
      "the visible answer\n[reasoning]\nsecond thought line\nand more",
      "first thought",
    );
    expect(r.content).toBe("the visible answer");
    expect(r.reasoning).toBe("first thought\n\nsecond thought line\nand more");
  });
  test("the folded block carries no channel markers", () => {
    const r = foldLeakedThinking("visible\n[reasoning]\ndeep thought", "");
    expect(r.reasoning).toBe("deep thought");
    expect(r.reasoning).not.toContain("reasoning]");
  });
  test("out-loud prose resuming after an explicit close stays visible", () => {
    const r = foldLeakedThinking(
      "[reasoning]\nsome monologue\n[/reasoning]\nthe real answer",
      "",
    );
    expect(r.content).toBe("the real answer");
    expect(r.reasoning).toBe("some monologue");
  });
  test("a turn that is only leaked thinking yields a clean think entry", () => {
    const r = foldLeakedThinking("[reasoning]\nquiet pondering\n</s>", "");
    expect(r.content).toBe("");
    expect(r.reasoning).toBe("quiet pondering");
  });
  test("a bare stop token is dropped, not folded", () => {
    const r = foldLeakedThinking("plain answer\n</s>", "");
    expect(r.content).toBe("plain answer");
    expect(r.reasoning).toBe("");
  });
  test("a garbled end marker still closes the block", () => {
    // Models copy the [reasoning] section headers cucode puts in their
    // history and mangle the closing tag ("[/reasoning e continued]"); an
    // exact-string match missed those, left the block open and swallowed the
    // real answer that followed into the think section.
    const r = foldLeakedThinking(
      "visible\n[reasoning]\ninner thought\n[/reasoning e continued]\nthe real answer",
      "",
    );
    expect(r.content).toBe("visible\nthe real answer");
    expect(r.reasoning).toBe("inner thought");
  });
  test("prose running into the end marker splits at the marker", () => {
    const r = foldLeakedThinking(
      "[reasoning]\nhow do I answer?[/reasoning] The answer is 42.",
      "",
    );
    expect(r.content).toBe("The answer is 42.");
    expect(r.reasoning).toBe("how do I answer?");
  });
  test("a stray end marker mid-sentence leaves the sentence intact, minus the tag", () => {
    const r = foldLeakedThinking("the answer is 42 [/reasoning] lines long", "");
    expect(r.content).toBe("the answer is 42 lines long");
    expect(r.reasoning).toBe("");
  });
  test("markers echoed inside the model's own thinking channel are stripped", () => {
    const r = foldLeakedThinking("plain answer", "[reasoning]\nreal thought line\n[/reasoning]");
    expect(r.content).toBe("plain answer");
    expect(r.reasoning).toBe("real thought line");
  });
  test("case and padding variants still count as markers", () => {
    const r = foldLeakedThinking("before\n[ Reasoning ]\nmonologue\n[ /REASONING ]\nafter", "");
    expect(r.content).toBe("before\nafter");
    expect(r.reasoning).toBe("monologue");
  });
  test("[analysis] markers fold into reasoning like [reasoning]", () => {
    const r = foldLeakedThinking("visible\n[analysis]\ninner thought\n[/analysis]\nanswer", "");
    expect(r.content).toBe("visible\nanswer");
    expect(r.reasoning).toBe("inner thought");
  });
  test("<think>/</think> markers fold into reasoning", () => {
    const r = foldLeakedThinking("visible\n<think>\ninner thought\n</think>\nanswer", "");
    expect(r.content).toBe("visible\nanswer");
    expect(r.reasoning).toBe("inner thought");
  });
  test("truncated </think closer splits prose without swallowing the answer", () => {
    const r = foldLeakedThinking("visible\n<think>\ninner thought\n</think The answer", "");
    expect(r.content).toBe("visible\nThe answer");
    expect(r.reasoning).toBe("inner thought");
  });
});
