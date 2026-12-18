// Token estimation must keep exact value semantics while the ASCII fast path
// and the per-message cache make it cheap: same totals for ASCII, Unicode,
// and mixed text; cache hits must not serve stale numbers after a message
// mutates.
import { describe, expect, test } from "bun:test";
import {
  estimateTokens,
  estimateContextTokens,
  IMAGE_TOKEN_COST,
  type ChatMessage,
} from "../src/api";

// Reference implementation: the pre-optimization loop, kept honest here.
function estimateTokensRef(text: string): number {
  if (!text) return 0;
  let ascii = 0;
  let nonAscii = 0;
  for (const ch of text) {
    if (ch.charCodeAt(0) < 128) ascii += 1;
    else nonAscii += 1;
  }
  return Math.ceil(ascii / 4) + nonAscii;
}

describe("estimateTokens", () => {
  test("empty and short strings", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("a")).toBe(1);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });

  test("ASCII fast path matches the reference loop", () => {
    const samples = [
      "hello world",
      "The quick brown fox jumps over the lazy dog 0123456789",
      "\t\n\r special! @#$%^&*()_+-={}[]|\\:;\"'<>,.?/~`",
      "a".repeat(1000),
      "x".repeat(999),
    ];
    for (const s of samples) expect(estimateTokens(s)).toBe(estimateTokensRef(s));
  });

  test("Unicode and mixed inputs keep the code-point estimate", () => {
    const samples = [
      "héllo wörld", // latin-1 supplement: one code point each
      "日本語のテキスト", // CJK: one per char
      "emoji 😀🎉 test", // surrogate pairs count as one code point
      "mixed ascii 42 with émojis 🚀 and 日本語",
      "⚠️ warning", // ZWJ-ish sequence
    ];
    for (const s of samples) expect(estimateTokens(s)).toBe(estimateTokensRef(s));
    // Spot-check the rule: every non-ASCII code point costs exactly 1.
    expect(estimateTokens("😀")).toBe(1);
    expect(estimateTokens("a😀")).toBe(2); // ceil(1/4) + 1
    expect(estimateTokens("日本")).toBe(2);
  });
});

describe("estimateContextTokens message cache", () => {
  test("totals match the per-message rules", () => {
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" }, // ceil(3/4)+4 = 5
      { role: "user", content: "hello" }, // ceil(5/4)+4 = 6
      { role: "assistant", content: "hi", name: "bot" }, // 1+4+1 = 6
      { role: "user", content: "see", images: ["data:image/jpeg;base64,x"] }, // 1+4+COST
    ];
    const total = estimateContextTokens(messages);
    expect(total).toBe(5 + 6 + 6 + 5 + IMAGE_TOKEN_COST);
  });

  test("tool_calls ride in the estimate and survive cache re-validation", () => {
    const msg: ChatMessage = {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "t1", type: "function", function: { name: "read_file", arguments: "{}" } }],
    };
    const first = estimateContextTokens([msg]);
    expect(first).toBe(estimateTokens(JSON.stringify(msg.tool_calls)) + 4);
    // Same object, same calls: cached total must match.
    expect(estimateContextTokens([msg])).toBe(first);
    // In-place mutation changes the length: the cache must notice.
    msg.tool_calls!.push({ id: "t2", type: "function", function: { name: "glob", arguments: "{}" } });
    const second = estimateContextTokens([msg]);
    expect(second).toBeGreaterThan(first);
    expect(second).toBe(estimateTokens(JSON.stringify(msg.tool_calls)) + 4);
  });

  test("content edits invalidate the cache", () => {
    const msg: ChatMessage = { role: "user", content: "one" };
    const before = estimateContextTokens([msg]);
    msg.content = "way longer content than before, by quite a margin";
    const after = estimateContextTokens([msg]);
    expect(after).toBeGreaterThan(before);
    expect(after).toBe(estimateTokens(msg.content) + 4);
  });

  test("repeated calls over a stable history are exact, not approximate", () => {
    const history: ChatMessage[] = Array.from({ length: 50 }, (_, i) => ({
      role: i % 2 ? "assistant" : "user",
      content: `turn ${i} ${"lorem ipsum dolor sit amet ".repeat(i % 7 + 1)}`,
    }));
    const first = estimateContextTokens(history);
    for (let pass = 0; pass < 3; pass += 1) {
      expect(estimateContextTokens(history)).toBe(first);
    }
    // Appending a turn changes only that turn's contribution.
    const extra: ChatMessage = { role: "user", content: "brand new tail message" };
    expect(estimateContextTokens([...history, extra])).toBe(first + estimateTokens(extra.content) + 4);
  });
});
