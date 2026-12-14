// The append-only entry log is the paging source for scrolled-back history;
// it must round-trip entries exactly and survive corrupt lines.
import { test, expect } from "bun:test";
import { rmSync } from "node:fs";
import {
  appendSessionEntry,
  clearSessionEntries,
  readSessionEntries,
  seedSessionEntries,
  sessionEntriesPath,
  type Entry,
} from "../src/session";

const id = `unit-entries-${Date.now()}-${Math.random().toString(36).slice(2)}`;
const cleanup = () => rmSync(sessionEntriesPath(id), { force: true });

const entry = (text: string): Entry => ({ kind: "assistant", text });

test("append and read round-trip entries in order", () => {
  cleanup();
  appendSessionEntry(id, entry("first"));
  appendSessionEntry(id, { kind: "tool", text: "second", fileRead: true, collapsed: true });
  const read = readSessionEntries(id);
  expect(read.map((e) => e.text)).toEqual(["first", "second"]);
  expect(read[1].fileRead).toBe(true);
  expect(read[1].collapsed).toBe(true);
  cleanup();
});

test("seed replaces the log; clear empties it", () => {
  cleanup();
  appendSessionEntry(id, entry("stale"));
  seedSessionEntries(id, [entry("a"), entry("b")]);
  expect(readSessionEntries(id).map((e) => e.text)).toEqual(["a", "b"]);
  clearSessionEntries(id);
  expect(readSessionEntries(id)).toEqual([]);
  cleanup();
});

test("corrupt and blank lines are skipped, not fatal", () => {
  cleanup();
  appendSessionEntry(id, entry("good1"));
  appendSessionEntry(id, entry("good2"));
  const { appendFileSync } = require("node:fs") as typeof import("node:fs");
  appendFileSync(sessionEntriesPath(id), "\nnot json\n", { encoding: "utf8" });
  const read = readSessionEntries(id);
  expect(read.map((e) => e.text)).toEqual(["good1", "good2"]);
  cleanup();
});

test("missing log reads as empty", () => {
  cleanup();
  expect(readSessionEntries(id)).toEqual([]);
});
