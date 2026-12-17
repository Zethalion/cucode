import { expect, test } from "bun:test";
import {
  estimateContextTokens,
  fitMessagesToWindow,
  parseContextOverflow,
  type ChatMessage,
} from "../src/api";

// The exact rejection the 524k Qwen server produced when a web session
// overflowed the window by 14 tokens.
const REAL_ERROR =
  'Provider returned HTTP 400: {"error": {"type": "invalid_request_error", ' +
  '"message": "maximum context length is 524288 tokens; prompt (524302 tokens) ' +
  'leaves no room to answer in the context; requests are never truncated", ' +
  '"code": "context_length_exceeded"}}';

test("parseContextOverflow reads cap and prompt size from the rejection", () => {
  expect(parseContextOverflow(REAL_ERROR)).toEqual({ cap: 524288, prompt: 524302 });
});

test("parseContextOverflow ignores unrelated errors", () => {
  expect(
    parseContextOverflow('Provider returned HTTP 400: {"message": "Unterminated string"}'),
  ).toBeNull();
});

test("parseContextOverflow tolerates providers that omit the numbers", () => {
  expect(parseContextOverflow("HTTP 400 context_length_exceeded")).toEqual({ cap: 0, prompt: 0 });
});

function turns(n: number): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: "sys" }];
  for (let i = 0; i < n; i += 1) {
    messages.push({ role: "user", content: `prompt ${i} ${"x".repeat(4000)}` });
    messages.push({
      role: "assistant",
      content: "answer",
      tool_calls: [{ id: `c${i}`, type: "function", function: { name: "shell", arguments: "{}" } }],
    });
    messages.push({ role: "tool", content: "out", tool_call_id: `c${i}`, name: "shell" });
  }
  return messages;
}

test("fitMessagesToWindow calibrates the drop with the provider's own numbers", () => {
  const messages = turns(20);
  const estimate = estimateContextTokens(messages);
  // The provider saw 1.4x our estimate (dense code + template overhead):
  // the fit must size the drop on the provider's scale, so the calibrated
  // history really lands under the cap instead of overflowing on retry.
  const overflow = { cap: 20000, prompt: Math.round(estimate * 1.4) };
  const fitted = fitMessagesToWindow(messages, overflow, estimate, 100000);
  expect(fitted.length).toBeLessThan(messages.length);
  expect(fitted[0].role).toBe("system");
  expect(estimateContextTokens(fitted) * 1.4).toBeLessThanOrEqual(20000);
  expect((fitted.length - 1) % 3).toBe(0); // whole turns only
});

test("fitMessagesToWindow keeps whole turns: no orphaned tool results", () => {
  const messages = turns(8);
  const estimate = estimateContextTokens(messages);
  // Ratio 1 (the provider agrees with the estimate) and a budget that keeps
  // a few whole turns: the kept tail must still break at user boundaries.
  const fitted = fitMessagesToWindow(messages, { cap: 5000, prompt: 5000 }, estimate, 5000);
  const kept = fitted.slice(1);
  expect(kept.length).toBeGreaterThan(0);
  expect(kept.length % 3).toBe(0); // user/assistant/tool triples intact
  expect(kept[0].role).toBe("user");
});

test("fitMessagesToWindow falls back to a safety factor without a prompt count", () => {
  const messages = turns(30);
  const fitted = fitMessagesToWindow(messages, { cap: 2000, prompt: 0 }, estimateContextTokens(messages), 2000);
  expect(estimateContextTokens(fitted)).toBeLessThanOrEqual(Math.floor((2000 - 100) / 1.35) + 1);
});
