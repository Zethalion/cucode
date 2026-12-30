// Project instruction files: AGENTS.md and HANDOVER.md, discovered in the
// workspace root and ingested automatically.
//
// The two files carry different weights and the model is told so:
//   AGENTS.md   the rules file - restrictive/permissive guidance for this
//               workspace ("follow these rules", not task state).
//   HANDOVER.md the work file - living task state for multi-session tasks; the
//               model treats it as current and keeps it updated along the way
//               (write_file/edit_file), closing each session with a clean
//               handover picture.
//
// Ingestion follows the prompt-cache rules exactly: while a session has no
// user turn yet the block rides in the frozen head (system prompt), added
// before the first prompt goes out - the same window thinking-level detection
// uses. Once the conversation started, the head is bytes-frozen, so a file
// change rides to the model as a system message appended at the end of the
// conversation instead (the mode-switch/tool-switch tail pattern): adds only
// at the tail, never disturbs the cached prefix.
//
// Change detection is a content snapshot per tab (st.projectDocsText),
// refreshed at every turn start by syncProjectDocs in sessions.ts.

import { systemMessage } from "./api";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const PROJECT_DOC_FILES = ["AGENTS.md", "HANDOVER.md"] as const;
export type ProjectDocName = (typeof PROJECT_DOC_FILES)[number];

/** Per-file ingest cap: a project file this big gets cut with a notice. */
export const PROJECT_DOC_MAX_CHARS = 12_000;
/** AGENTS.md cap inside a subagent brief: workers get the rules, trimmed hard. */
export const PROJECT_DOC_WORKER_MAX_CHARS = 4_000;

export interface ProjectDoc {
  name: ProjectDocName;
  path: string;
  text: string;
  truncated: boolean;
}

/** Read both files from the workspace root; missing or empty ones skip. */
export function discoverProjectDocs(cwd: string): ProjectDoc[] {
  const docs: ProjectDoc[] = [];
  for (const name of PROJECT_DOC_FILES) {
    const path = join(cwd, name);
    let raw: string;
    try {
      if (!existsSync(path)) continue;
      raw = readFileSync(path, "utf8");
    } catch {
      continue; // unreadable (locked, bad symlink): treat as absent
    }
    const text = raw.trim();
    if (!text) continue;
    const truncated = text.length > PROJECT_DOC_MAX_CHARS;
    docs.push({
      name,
      path,
      text: truncated ? text.slice(0, PROJECT_DOC_MAX_CHARS) : text,
      truncated,
    });
  }
  return docs;
}

const DOC_FRAMING: Record<ProjectDocName, string> = {
  "AGENTS.md":
    "Project rules from AGENTS.md - binding for this workspace. Follow them; when a rule blocks what was asked, say so instead of working around it silently.",
  "HANDOVER.md":
    "Work file HANDOVER.md - living task state for multi-session work, not rules. Treat it as the current picture, and update it along the way when the picture changes (decisions, progress, state, pending steps) with write_file/edit_file; bring it to a clean handover state before ending a session on a long task.",
};

/**
 * The comparison snapshot: file names plus verbatim text. Whitespace is
 * normalized so a trailing newline edit does not count as a change.
 */
export function projectDocsSnapshot(docs: ProjectDoc[]): string {
  return docs.map((d) => `${d.name}\n${d.text.replace(/\s+/g, " ").trim()}`).join("\n\n");
}

/** The system-prompt head block: framing per file, then the verbatim text. */
export function renderProjectDocsBlock(docs: ProjectDoc[]): string {
  if (!docs.length) return "";
  const parts = [
    "[project instruction files, read from the workspace root at session start]",
  ];
  for (const doc of docs) {
    const cut = doc.truncated
      ? `\n[...truncated at ${PROJECT_DOC_MAX_CHARS.toLocaleString("en-US")} characters]`
      : "";
    parts.push(`${DOC_FRAMING[doc.name]}\n\n${doc.text}${cut}`);
  }
  return parts.join("\n\n");
}

/** Marker carried by the tail system message that announces a docs change. */
export const PROJECT_DOCS_NOTE = "Project docs changed this session:";

/** The tail note for the current file set; "" when the workspace has none. */
export function projectDocsNoteText(docs: ProjectDoc[]): string {
  if (!docs.length) return "";
  const parts = [
    `${PROJECT_DOCS_NOTE} re-read from the workspace root, this is the current state - it supersedes whatever was ingested at session start.`,
  ];
  for (const doc of docs) {
    const cut = doc.truncated
      ? `\n[...truncated at ${PROJECT_DOC_MAX_CHARS.toLocaleString("en-US")} characters]`
      : "";
    parts.push(`${DOC_FRAMING[doc.name]}\n\n${doc.text}${cut}`);
  }
  return parts.join("\n\n");
}

/**
 * Keep the tail docs note in sync with the current file set, mirroring
 * ensureModeNoteMessages: a note is replaced, never stacked, and an empty
 * desired note drops an existing one (files deleted mid-session). Returns
 * true when messages changed.
 */
export function ensureProjectDocsNoteMessages(
  messages: { role: string; content?: string }[],
  desired: string,
): boolean {
  const latest = [...messages]
    .reverse()
    .find((m) => m.role === "system" && String(m.content ?? "").startsWith(PROJECT_DOCS_NOTE));
  if (!desired) {
    if (!latest) return false;
    messages.splice(messages.lastIndexOf(latest), 1);
    return true;
  }
  if (latest && String(latest.content) === desired) return false;
  const last = messages[messages.length - 1];
  if (last && last.role === "system" && String(last.content ?? "").startsWith(PROJECT_DOCS_NOTE)) {
    messages[messages.length - 1] = systemMessage(desired);
  } else {
    messages.push(systemMessage(desired));
  }
  return true;
}

/**
 * AGENTS.md rules for a subagent brief: workers read-only follow the rules
 * too, but never need the handover state (they cannot write it). "" when the
 * file is absent.
 */
export function projectRulesForWorker(cwd: string): string {
  const doc = discoverProjectDocs(cwd).find((d) => d.name === "AGENTS.md");
  if (!doc) return "";
  return doc.text.length > PROJECT_DOC_WORKER_MAX_CHARS
    ? `${doc.text.slice(0, PROJECT_DOC_WORKER_MAX_CHARS)}\n[...truncated]`
    : doc.text;
}
