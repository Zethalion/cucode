// resumePending must survive a session save/resume cycle: a session that was
// saved while a stopped turn still awaited resume keeps its empty-Enter
// affordance, and junk or legacy records load as "nothing to resume".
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
    name: `resume test ${id}`,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    model: "m",
    providerUrl: "http://x",
    tokensUsed: 1,
    messages: [{ role: "assistant", content: "partial answer" }],
    entries: [],
    history: [],
    queue: [],
    ...extra,
  };
}

function readBack(id: string): SessionRecord | undefined {
  return readAllSessions().find((s) => s.id === id);
}

test("a pending resume round-trips through save and read", () => {
  const id = `unit-resume-${Date.now()}-1`;
  made.push(id);
  saveSession(record(id, { resumePending: true }));
  expect(readBack(id)?.resumePending).toBe(true);
});

test("a finished session persists no resume flag", () => {
  const id = `unit-resume-${Date.now()}-2`;
  made.push(id);
  saveSession(record(id, { resumePending: false }));
  expect(readBack(id)?.resumePending).toBe(false);
});

test("legacy records without the field load as false, not undefined", () => {
  const id = `unit-resume-${Date.now()}-3`;
  made.push(id);
  saveSession(record(id, {}));
  expect(readBack(id)?.resumePending).toBe(false);
});

test("a stray non-boolean in a hand-edited file loads as false", () => {
  const id = `unit-resume-${Date.now()}-4`;
  made.push(id);
  saveSession(Object.assign(record(id, {}), { resumePending: "yes" as unknown as boolean }));
  expect(readBack(id)?.resumePending).toBe(false);
});
