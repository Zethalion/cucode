// The next-steps box must survive a session save/resume cycle exactly as it
// stood at save time: open stays open, dismissed stays dismissed, and junk
// read back from a hand-edited session file degrades to "no popup".
import { test, expect, afterEach } from "bun:test";
import { rmSync } from "node:fs";
import {
  readAllSessions,
  saveSession,
  sessionFilePath,
  type SessionRecord,
} from "../src/session";

const made: string[] = [];
afterEach(() => {
  while (made.length) rmSync(sessionFilePath(made.pop()!), { force: true });
});

function record(id: string, extra: Partial<SessionRecord>): SessionRecord {
  return {
    id,
    name: `sugg test ${id}`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    model: "m",
    providerUrl: "http://x",
    tokensUsed: 1,
    messages: [{ role: "user", content: "go" }],
    entries: [],
    history: [],
    queue: [],
    ...extra,
  };
}

function readBack(id: string): SessionRecord | undefined {
  return readAllSessions().find((s) => s.id === id);
}

test("an open popup round-trips with items and highlighted index", () => {
  const id = `unit-sugg-${Date.now()}-1`;
  made.push(id);
  saveSession(
    record(id, {
      suggestions: {
        items: [
          { title: "Run the suite", detail: "bun test tests/" },
          { title: "Commit", detail: "conventional message" },
        ],
        index: 1,
      },
    }),
  );
  const back = readBack(id);
  expect(back?.suggestions).toEqual({
    items: [
      { title: "Run the suite", detail: "bun test tests/" },
      { title: "Commit", detail: "conventional message" },
    ],
    index: 1,
  });
});

test("a dismissed popup persists as dismissed (null, not resurrected)", () => {
  const id = `unit-sugg-${Date.now()}-2`;
  made.push(id);
  saveSession(record(id, { suggestions: null }));
  expect(readBack(id)?.suggestions).toBeNull();
});

test("legacy records without the field load as undefined", () => {
  const id = `unit-sugg-${Date.now()}-3`;
  made.push(id);
  saveSession(record(id, {}));
  expect(readBack(id)?.suggestions).toBeUndefined();
});

test("malformed popups are dropped or clamped, never fatal", () => {
  const junk = `unit-sugg-${Date.now()}-4`;
  const stray = `unit-sugg-${Date.now()}-5`;
  made.push(junk, stray);
  saveSession(
    Object.assign(record(junk, {}), {
      suggestions: {
        items: [{ title: "" }, { detail: "no title" }, 42, { title: "ok one" }],
        index: 9,
      },
    }),
  );
  // Only one titled item survives; fewer than two is no popup at all.
  expect(readBack(junk)?.suggestions).toBeUndefined();

  saveSession(
    Object.assign(record(stray, {}), {
      suggestions: {
        items: [
          { title: " a ", detail: 7 as unknown as string },
          { title: "b" },
          { title: "c" },
          { title: "d" },
          { title: "e" },
          { title: "f" },
        ],
        index: -3,
      },
    }),
  );
  // Trimmed fields, blank detail, capped at 4 items, bad index -> 0.
  expect(readBack(stray)?.suggestions).toEqual({
    items: [
      { title: "a", detail: "" },
      { title: "b", detail: "" },
      { title: "c", detail: "" },
      { title: "d", detail: "" },
    ],
    index: 0,
  });
});

test("titleState survives the read whitelist it used to be dropped by", () => {
  const id = `unit-sugg-${Date.now()}-6`;
  made.push(id);
  saveSession(record(id, { titleState: "model" }));
  expect(readBack(id)?.titleState).toBe("model");
});
