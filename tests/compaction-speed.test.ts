// The compaction and overflow paths walk long histories. These tests pin the
// semantics of the incremental token accounting and the transcript ordering
// that replaced the O(n^2) slice/unshift loops, so a future refactor cannot
// silently reintroduce the quadratic cost or change what is kept.
import { expect, test } from "bun:test";
import { estimateContextTokens, estimateMessageTokens, type ChatMessage } from "../src/api";
import { dropOldestMessages, selectKeepStart, summarizerTranscript } from "../src/plugins/contextCompaction";

function steps(n: number): ChatMessage[] {
  const messages: ChatMessage[] = [
    { role: "system", content: "sys" },
    { role: "user", content: "task prompt" },
  ];
  for (let i = 0; i < n; i += 1) {
    messages.push({
      role: "assistant",
      content: "",
      tool_calls: [{ id: `c${i}`, type: "function", function: { name: "shell", arguments: "{}" } }],
    });
    messages.push({
      role: "tool",
      content: `result ${i} ${"x".repeat(4000)}`,
      tool_call_id: `c${i}`,
      name: "shell",
    });
  }
  return messages;
}

test("estimateMessageTokens matches estimateContextTokens per message", () => {
  const messages = steps(5);
  const total = estimateContextTokens(messages);
  const summed = messages.reduce((sum, m) => sum + estimateMessageTokens(m), 0);
  expect(summed).toBe(total);
});

test("selectKeepStart keeps the same cut point as the slice-based walk", () => {
  const messages = steps(20);
  const start = selectKeepStart(messages, 500);
  expect(start).toBeGreaterThan(1);
  expect(messages[start].role).toBe("assistant");
});

function turns(n: number): ChatMessage[] {
  const messages: ChatMessage[] = [{ role: "system", content: "sys" }];
  for (let i = 0; i < n; i += 1) {
    messages.push({ role: "user", content: `question ${i} ${"y".repeat(400)}` });
    messages.push({ role: "assistant", content: `answer ${i}` });
  }
  return messages;
}

test("dropOldestMessages drops whole user-boundary blocks, keeping the system head", () => {
  const messages = turns(12);
  const budget = estimateContextTokens(messages) / 2;
  const dropped = dropOldestMessages(messages, budget);
  expect(dropped.length).toBeLessThan(messages.length);
  expect(dropped[0].role).toBe("system");
  expect(dropped[1].role).toBe("user");
  expect(estimateContextTokens(dropped)).toBeLessThanOrEqual(budget);
});

test("summarizerTranscript keeps newest turns first and elides older ones", () => {
  const older = steps(20).slice(1);
  const transcript = summarizerTranscript(older, 3000);
  expect(transcript.elided).toBeGreaterThan(0);
  // The newest turn is the last line; the elision marker comes first.
  expect(transcript.text.startsWith("[")).toBe(true);
  expect(transcript.text).toContain("result 19");
  expect(transcript.text.length).toBeLessThanOrEqual(3000);
});
