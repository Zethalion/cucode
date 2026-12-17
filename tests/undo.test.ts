import { describe, expect, test } from "bun:test";
import { undoHistory } from "../src/undo";
import type { ChatMessage } from "../src/api";
import type { Entry } from "../src/ui";

const sys: ChatMessage = { role: "system", content: "prompt" };
const user = (content: string): ChatMessage => ({ role: "user", content });
const assistant = (content: string): ChatMessage => ({ role: "assistant", content });

describe("undoHistory", () => {
  test("pairs a plain prompt turn in both histories", () => {
    const entries: Entry[] = [
      { kind: "user", text: "hello" },
      { kind: "assistant", text: "hi" },
    ];
    const messages = [sys, user("hello"), assistant("hi")];
    expect(undoHistory(entries, messages)).toEqual([
      { entryIndex: 0, messageIndex: 1, prompt: "hello" },
    ]);
  });
  test("attachment-expanded content pairs and restores the raw prompt", () => {
    const entries: Entry[] = [{ kind: "user", text: "look at @a.ts" }];
    const messages = [sys, user("look at @a.ts\n\nAttached files:\n\ncontents")];
    expect(undoHistory(entries, messages)[0].prompt).toBe("look at @a.ts");
  });
  test("injected memory notes are turns neither here nor anywhere", () => {
    const entries: Entry[] = [
      { kind: "user", text: "go" },
      { kind: "assistant", text: "ok" },
      { kind: "tool", text: "[memory saved: did a thing]" },
    ];
    const messages = [sys, user("go"), assistant("ok"), user("[memory saved: did a thing]")];
    const turns = undoHistory(entries, messages);
    expect(turns).toHaveLength(1);
    expect(turns[0].prompt).toBe("go");
  });
  test("detail-view entries (no wire message) are skipped", () => {
    const entries: Entry[] = [
      { kind: "user", text: "go" },
      { kind: "user", text: "detail view: a.png · full" },
      { kind: "user", text: "again" },
      { kind: "assistant", text: "twice" },
    ];
    const messages = [sys, user("go"), assistant("once"), user("again"), assistant("twice")];
    const turns = undoHistory(entries, messages);
    expect(turns.map((turn) => turn.prompt)).toEqual(["go", "again"]);
    expect(turns[1].entryIndex).toBe(2);
  });
  test("repeat prompts pair into distinct turns, in order", () => {
    const entries: Entry[] = [
      { kind: "user", text: "x" },
      { kind: "assistant", text: "1" },
      { kind: "user", text: "x" },
      { kind: "assistant", text: "2" },
    ];
    const messages = [sys, user("x"), assistant("1"), user("x"), assistant("2")];
    const turns = undoHistory(entries, messages);
    expect(turns.map((turn) => turn.entryIndex)).toEqual([0, 2]);
    expect(turns.map((turn) => turn.messageIndex)).toEqual([1, 3]);
  });
  test("a fresh conversation has nothing to undo", () => {
    expect(undoHistory([], [sys])).toEqual([]);
  });
});
