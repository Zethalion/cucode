import { describe, expect, test } from "bun:test";
import { ThinkingRouter } from "../src/api";

// The router decides, live, which channel streamed text belongs to: prose
// before a [reasoning] marker line, thought after it, prose again after a
// close marker. The finalize fold (foldLeakedThinking) stays the authority
// on the result; these tests pin that the live display agrees with it, so
// a leaked monologue never flashes in the answer and then disappears.

function collect(chunks: string[]): { prose: string; think: string } {
  const r = new ThinkingRouter();
  let prose = "";
  let think = "";
  for (const c of chunks) {
    const out = r.feed(c);
    prose += out.prose;
    think += out.think;
  }
  const tail = r.flush();
  return { prose: prose + tail.prose, think: think + tail.think };
}

describe("ThinkingRouter", () => {
  test("plain prose streams whole, with no marker held back", () => {
    const r = collect(["all good ", "here\nsecond line"]);
    expect(r.prose).toBe("all good here\nsecond line");
    expect(r.think).toBe("");
  });

  test("prose lines starting with brackets are not treated as markers", () => {
    const r = collect(["[info] note\n[x] done\n"]);
    expect(r.prose).toBe("[info] note\n[x] done\n");
    expect(r.think).toBe("");
  });

  test("an open marker line routes the rest of the stream to think", () => {
    const r = collect(["the answer\n[reasoning]\nmonologue keeps going"]);
    expect(r.prose).toBe("the answer\n");
    expect(r.think).toBe("monologue keeps going");
  });

  test("a marker split across chunks still routes", () => {
    const r = collect(["hi\n[re", "asoning]\nmore thought"]);
    expect(r.prose).toBe("hi\n");
    expect(r.think).toBe("more thought");
  });

  test("a close marker returns prose mid-line", () => {
    const r = collect(["[reasoning]\nthink on[/reasoning] out loud\n"]);
    expect(r.think).toBe("think on\n");
    expect(r.prose).toBe("out loud\n");
  });

  test("garbled open and close markers are honored", () => {
    const open = collect(["answer\n[reasoning e continued]\ninner"]);
    expect(open.prose).toBe("answer\n");
    expect(open.think).toBe("inner");
    const close = collect(["[reasoning]\ninner\n[/reasoning e continued]\nreal answer\n"]);
    expect(close.think).toBe("inner\n");
    expect(close.prose).toBe("real answer\n");
  });

  test("bare stop tokens open and close the thought channel", () => {
    const r = collect(["answer\n<s>\npondering\n</s>\nback to prose\n"]);
    expect(r.prose).toBe("answer\nback to prose\n");
    expect(r.think).toBe("pondering\n");
  });

  test("a thought block that never closes flushes whole into think", () => {
    const r = collect(["visible\n[reasoning]\nendless pondering"]);
    expect(r.prose).toBe("visible\n");
    expect(r.think).toBe("endless pondering");
  });

  test("a mid-sentence marker mention stays prose", () => {
    const r = collect(["I wrote [reasoning] by accident"]);
    expect(r.prose).toBe("I wrote [reasoning] by accident");
    expect(r.think).toBe("");
  });

  test("partial tokens that turn out ordinary flush without loss", () => {
    const r = collect(["use [reason", "ing] sparingly\n"]);
    expect(r.prose).toBe("use [reasoning] sparingly\n");
    expect(r.think).toBe("");
  });

  test("[analysis] markers route to think", () => {
    const r = collect(["visible\n[analysis]\npondering\n[/analysis]\nanswer\n"]);
    expect(r.prose).toBe("visible\nanswer\n");
    expect(r.think).toBe("pondering\n");
  });

  test("<think>/</think> markers route to think", () => {
    const r = collect(["visible\n<think>\npondering\n</think>\nanswer\n"]);
    expect(r.prose).toBe("visible\nanswer\n");
    expect(r.think).toBe("pondering\n");
  });

  test("truncated </think routes back to prose", () => {
    const r = collect(["visible\n<think>\npondering\n</think The answer\n"]);
    expect(r.prose).toBe("visible\nThe answer\n");
    expect(r.think).toBe("pondering\n");
  });
});
