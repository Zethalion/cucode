// Project instruction files (AGENTS.md / HANDOVER.md): discovery, framing,
// change snapshots and the tail-note sync. The head/tail routing itself is
// covered by project-docs-smoke; this pins the pure functions.
import { test, expect } from "bun:test";
import type { ChatMessage } from "../src/api";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  PROJECT_DOC_MAX_CHARS,
  discoverProjectDocs,
  ensureProjectDocsNoteMessages,
  projectDocsNoteText,
  projectDocsSnapshot,
  projectRulesForWorker,
  renderProjectDocsBlock,
} from "../src/projectdocs";

function workspace(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "cucode-projectdocs-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

test("both files are discovered, framed by role, and ordered AGENTS first", () => {
  const dir = workspace({
    "AGENTS.md": "# Rules\nNever push to upstream.",
    "HANDOVER.md": "## State\nPhase 2 mid-flight.",
  });
  const docs = discoverProjectDocs(dir);
  expect(docs.map((d) => d.name)).toEqual(["AGENTS.md", "HANDOVER.md"]);
  const block = renderProjectDocsBlock(docs);
  expect(block).toContain("Project rules from AGENTS.md");
  expect(block).toContain("Never push to upstream.");
  expect(block).toContain("Work file HANDOVER.md");
  expect(block).toContain("Phase 2 mid-flight.");
  // Rules framing lands before the work framing: AGENTS.md is listed first.
  expect(block.indexOf("Project rules")).toBeLessThan(block.indexOf("Work file"));
  rmSync(dir, { recursive: true, force: true });
});

test("missing, empty and unreadable files skip; only HANDOVER works alone", () => {
  const dir = workspace({ "HANDOVER.md": "   \n" });
  expect(discoverProjectDocs(dir)).toEqual([]);
  writeFileSync(join(dir, "HANDOVER.md"), "still going");
  const docs = discoverProjectDocs(dir);
  expect(docs.map((d) => d.name)).toEqual(["HANDOVER.md"]);
  expect(renderProjectDocsBlock(docs)).toContain("Work file HANDOVER.md");
  rmSync(dir, { recursive: true, force: true });
});

test("an oversized file is cut at the cap with a visible notice", () => {
  const dir = workspace({ "AGENTS.md": "x".repeat(PROJECT_DOC_MAX_CHARS + 500) });
  const [doc] = discoverProjectDocs(dir);
  expect(doc.truncated).toBe(true);
  expect(doc.text.length).toBe(PROJECT_DOC_MAX_CHARS);
  expect(renderProjectDocsBlock([doc])).toContain("truncated at");
  rmSync(dir, { recursive: true, force: true });
});

test("the snapshot ignores trailing whitespace but not content edits", () => {
  const dir = workspace({ "AGENTS.md": "rule one" });
  const before = projectDocsSnapshot(discoverProjectDocs(dir));
  writeFileSync(join(dir, "AGENTS.md"), "rule one\n\n\n");
  expect(projectDocsSnapshot(discoverProjectDocs(dir))).toBe(before);
  writeFileSync(join(dir, "AGENTS.md"), "rule one\nrule two");
  expect(projectDocsSnapshot(discoverProjectDocs(dir))).not.toBe(before);
  rmSync(dir, { recursive: true, force: true });
});

test("the tail note is appended once, replaced on change, never stacked", () => {
  const messages: ChatMessage[] = [
    { role: "system", content: "head" },
    { role: "user", content: "go" },
    { role: "assistant", content: "done" },
  ];
  const first = "Project docs changed this session:\n\nAGENTS.md v1";
  expect(ensureProjectDocsNoteMessages(messages, first)).toBe(true);
  expect(messages[messages.length - 1]).toEqual({
    role: "system",
    content: first,
    timestamp: expect.any(Number),
  });
  expect(ensureProjectDocsNoteMessages(messages, first)).toBe(false);
  const second = "Project docs changed this session:\n\nAGENTS.md v2";
  expect(ensureProjectDocsNoteMessages(messages, second)).toBe(true);
  expect(messages.filter((m) => m.content?.startsWith("Project docs changed"))).toHaveLength(1);
  expect(messages[messages.length - 1].content).toBe(second);
  // Files deleted mid-session: the stale note is dropped, not left behind.
  expect(ensureProjectDocsNoteMessages(messages, "")).toBe(true);
  expect(messages.filter((m) => m.content?.startsWith("Project docs changed"))).toHaveLength(0);
  expect(ensureProjectDocsNoteMessages(messages, "")).toBe(false);
});

test("the note text carries both roles and supersedes the start-of-session copy", () => {
  const dir = workspace({ "AGENTS.md": "rule", "HANDOVER.md": "state" });
  const note = projectDocsNoteText(discoverProjectDocs(dir));
  expect(note).toContain("Project docs changed this session:");
  expect(note).toContain("Project rules from AGENTS.md");
  expect(note).toContain("Work file HANDOVER.md");
  rmSync(dir, { recursive: true, force: true });
});

test("worker briefs get AGENTS.md rules only, hard-trimmed", () => {
  const dir = workspace({ "AGENTS.md": "read-only rules", "HANDOVER.md": "work state" });
  expect(projectRulesForWorker(dir)).toBe("read-only rules");
  const rmDir = workspace({ "HANDOVER.md": "state only" });
  expect(projectRulesForWorker(rmDir)).toBe("");
  rmSync(dir, { recursive: true, force: true });
  rmSync(rmDir, { recursive: true, force: true });
});
