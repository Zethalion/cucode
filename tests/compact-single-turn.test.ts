import { expect, test } from "bun:test";
import { estimateContextTokens, fitMessagesToWindow, type ChatMessage } from "../src/api";
import { selectKeepStart } from "../src/plugins/contextCompaction";

// A coding session can run one user prompt through dozens of tool-call steps.
// With no later user boundary, compaction and overflow fitting used to find no
// cut point and skip, letting the prompt grow past the provider window.
function singleUserSteps(n: number): ChatMessage[] {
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

test("selectKeepStart cuts a single-user agentic loop at an assistant boundary", () => {
  const messages = singleUserSteps(20);
  const start = selectKeepStart(messages, 500);
  expect(start).toBeGreaterThan(1);
  expect(messages[start].role).toBe("assistant");
});

test("fitMessagesToWindow drops whole steps in a single-user loop, keeping system and user", () => {
  const messages = singleUserSteps(20);
  const estimate = estimateContextTokens(messages);
  const fitted = fitMessagesToWindow(messages, { cap: 5000, prompt: estimate }, estimate, 5000);
  expect(fitted.length).toBeLessThan(messages.length);
  expect(fitted[0].role).toBe("system");
  expect(fitted[1].role).toBe("user");
  expect(fitted[2].role).toBe("assistant");
  expect((fitted.length - 2) % 2).toBe(0); // whole assistant/tool pairs
});

// After a successful compaction the window is [system, summary note, user,
// assistant/tool steps]. The sole user turn now sits at index 2, and the old
// "latest user turn" rule returned 2 as the cut point: compaction then kept the
// whole agentic tail and only re-summarized the summary note (dropped: 1).
function postCompactionSteps(n: number): ChatMessage[] {
  const messages: ChatMessage[] = [
    { role: "system", content: "sys" },
    { role: "system", content: "Earlier conversation summary:\nold notes" },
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

test("selectKeepStart cuts a single-user loop after compaction, not the summary note", () => {
  const messages = postCompactionSteps(20);
  const start = selectKeepStart(messages, 500);
  expect(start).toBeGreaterThan(2);
  expect(start).not.toBe(2);
  expect(messages[start].role).toBe("assistant");
});

test("fitMessagesToWindow drops whole steps after compaction, keeping summary and user", () => {
  const messages = postCompactionSteps(20);
  const estimate = estimateContextTokens(messages);
  const fitted = fitMessagesToWindow(messages, { cap: 5000, prompt: estimate }, estimate, 5000);
  expect(fitted.length).toBeLessThan(messages.length);
  expect(fitted[0].role).toBe("system");
  expect(fitted[1].role).toBe("system");
  expect(String(fitted[1].content)).toContain("Earlier conversation summary");
  expect(fitted[2].role).toBe("user");
  expect(fitted[3].role).toBe("assistant");
  expect((fitted.length - 3) % 2).toBe(0); // whole assistant/tool pairs
});
