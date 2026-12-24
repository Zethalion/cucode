// Popup surfaces: the resume picker, the @ file-typeahead, the next-steps
// suggestion accepters, and the /undo history popup with its rollbacks.
// Carved from main.ts in the main-split refactor, verbatim; setFileIndex
// is the single seam for the two config-invalidation writes left in main.ts.

import { entryClockStamp, submit } from "./dispatch";
import { createState, ensureModeNote, formatSessionTime, logAction, openTab, restoreSession, saveCurrentSession, saveTabLayout, state, tabIsEmpty } from "./sessions";
import { ChatMessage, estimateContextTokens } from "./api";
import { collectWorkspaceFiles, matchWorkspaceFiles } from "./filematches";
import { redactSecrets } from "./redact";
import { bumpTranscript, drawInputOnly, drawNow } from "./render";
import { SessionRecord, findSessions, readAllSessions, readSessionEntries, readTabLayout, seedSessionEntries } from "./session";
import { stripControls } from "./text";
import { SuggestionItem } from "./ui";
import { UndoTarget, undoHistory } from "./undo";
import { config, info, start } from "./main";


export let fileIndex: string[] | null = null;

export const FILE_POPUP_LIMIT = 10;
/** How many sessions the resume picker lists (newest first). */
export const SESSION_PICKER_LIMIT = 20;

/** Open the centered resume-session picker over the chat. */
export function openSessionPopup(sessions: SessionRecord[]): void {
  state.sessionPopup = {
    index: 0,
    items: sessions.slice(0, SESSION_PICKER_LIMIT).map((session) => ({
      id: session.id,
      name: stripControls(session.name),
      updated: formatSessionTime(session.updatedAt),
      model: session.model,
      // The stored system message is not a conversation turn.
      messages: Math.max(0, session.messages.length - 1),
      current: session.id === state.session.id,
    })),
  };
  drawNow();
}

export function closeSessionPopup(): void {
  state.sessionPopup = null;
  drawNow();
}

export function moveSessionPopup(step: number): void {
  const popup = state.sessionPopup;
  if (!popup || popup.items.length === 0) return;
  const n = popup.items.length;
  popup.index = (popup.index + step + n) % n;
  drawNow();
}

/** Resume the highlighted picker row; re-reads the record from disk. */
export function acceptSessionPopup(): void {
  const popup = state.sessionPopup;
  if (!popup || popup.items.length === 0) {
    closeSessionPopup();
    return;
  }
  const item = popup.items[Math.min(popup.index, popup.items.length - 1)];
  state.sessionPopup = null;
  const record = readAllSessions().find((session) => session.id === item.id);
  if (!record) {
    info(`Session ${item.id} is no longer on disk.`);
    return;
  }
  applyResumedSession(record);
}

export function applyResumedSession(chosen: SessionRecord): void {
  if (tabIsEmpty(state)) {
    // An empty tab resumes in place; the tab was opened for this session.
    restoreSession(chosen);
    saveCurrentSession();
    saveTabLayout();
  } else {
    // The active tab already holds a conversation: resume in a new tab.
    const st = createState();
    restoreSession(chosen, st);
    openTab(st);
    saveCurrentSession(st);
  }
  logAction("session_resume", { id: chosen.id, name: chosen.name });
  info(`Resumed session ${chosen.name} (${chosen.id}).`);
  drawNow();
}

/**
 * The session `--resume last` / `/resume last` should land on: the newest one
 * this folder had open (the tab layout it left behind), falling back to the
 * globally newest record. The fallback alone is unreliable - the sessions dir
 * is shared across every folder and every smoke test, so a test run in another
 * window can write a newer record and "last" resumes a stranger's session.
 */
function lastSessionForFolder(sessions: SessionRecord[]): SessionRecord | undefined {
  const layout = readTabLayout(process.cwd());
  if (layout) {
    const byId = new Map(sessions.map((session) => [session.id, session]));
    const mine = layout.tabs
      .map((id) => byId.get(id))
      .filter((session): session is SessionRecord => session !== undefined)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    if (mine.length) return mine[0];
  }
  return sessions[0];
}

export function resumeSession(arg: string): void {
  const sessions = readAllSessions();
  if (sessions.length === 0) {
    info("No saved sessions found.");
    return;
  }

  // A bare /resume (or bare --resume) opens the picker instead of silently
  // resuming the globally newest snapshot: the sessions dir is shared across
  // projects and smoke tests, so "latest" is often a mock test session.
  if (!arg) {
    openSessionPopup(sessions);
    return;
  }

  let chosen: SessionRecord | undefined;

  if (arg.toLowerCase() === "last") {
    chosen = lastSessionForFolder(sessions);
  } else {
    const matches = findSessions(arg, sessions);
    if (matches.length === 0) {
      info(`No session matching "${arg}". Use /sessions.`);
      return;
    }
    if (matches.length > 1) {
      // Ambiguous: let the user pick from the matches instead of guessing.
      openSessionPopup(matches);
      return;
    }
    chosen = matches[0];
  }

  if (!chosen) {
    info("No session selected.");
    return;
  }

  applyResumedSession(chosen);
}

export function ensureFileIndex(): string[] {
  if (fileIndex === null) {
    fileIndex = collectWorkspaceFiles(process.cwd());
  }
  return fileIndex;
}

/**
 * Find the `@` token immediately before the cursor. The query is the text
 * after `@` up to the cursor, so editing or deleting changes the match list.
 */
export function fileQueryAtCursor(): { start: number; query: string } | null {
  let start = -1;

  for (let i = state.cursor - 1; i >= 0; i -= 1) {
    if (state.input[i] === "@" && (i === 0 || /\s/.test(state.input[i - 1]))) {
      start = i;
      break;
    }
  }

  if (start < 0) return null;
  return { start, query: state.input.slice(start + 1, state.cursor) };
}

export function refreshFilePopup(openIfNew = false): void {
  const location = fileQueryAtCursor();

  if (!location) {
    state.filePopup = null;
    return;
  }

  if (!state.filePopup && !openIfNew) return;

  const matches = matchWorkspaceFiles(
    location.query,
    ensureFileIndex(),
    FILE_POPUP_LIMIT,
  );

  if (state.filePopup) {
    state.filePopup.start = location.start;
    state.filePopup.query = location.query;
    state.filePopup.matches = matches;
    state.filePopup.index =
      matches.length === 0 ? 0 : Math.min(state.filePopup.index, matches.length - 1);
  } else {
    state.filePopup = {
      start: location.start,
      query: location.query,
      matches,
      index: 0,
    };
  }
}

export function moveFilePopup(direction: -1 | 1): void {
  const popup = state.filePopup;
  if (!popup || popup.matches.length === 0) return;

  popup.index = (popup.index + direction + popup.matches.length) % popup.matches.length;
  drawNow();
}

export function acceptFilePopup(submitAfter = false): void {
  const popup = state.filePopup;
  if (!popup) return;

  if (popup.matches.length === 0) {
    state.filePopup = null;
    if (submitAfter) {
      submit();
    } else {
      info("No matching file selected.");
    }
    return;
  }

  const selected = popup.matches[popup.index] ?? popup.matches[0];
  logAction("file_selected", { path: selected, query: popup.query });
  const inserted = selected.includes(" ") ? `"${selected}"` : selected;
  const prefix = state.input.slice(0, popup.start + 1);
  const suffix = state.input.slice(state.cursor);

  state.input = prefix + inserted + suffix;
  state.cursor = prefix.length + inserted.length;
  state.filePopup = null;

  if (submitAfter) {
    submit();
  } else {
    drawInputOnly();
  }
}

/**
 * Extract the numbered direction choices from an assistant reply so they can be
 * offered as a clickable popup above the input box. The system prompt asks the
 * model for at most 4 suggestions, so we cap the list at 4 and ignore replies
 * with fewer than 2 items (a lone numbered line is prose, not a menu). The
 * matched lines are also removed from `stripped` so the transcript shows the
 * prose only — the choices live in the popup, not twice on screen.
 */
export function parseSuggestions(text: string): { items: SuggestionItem[]; stripped: string } {
  const items: SuggestionItem[] = [];
  const kept: string[] = [];
  for (const line of text.split("\n")) {
    const match = /^\s*(\d{1})[.)]\s+(\S.*)$/.exec(line);
    if (match && items.length < 4) {
      const label = match[2].replace(/\*\*/g, "").trim();
      if (label) {
        items.push(splitSuggestion(label));
        continue;
      }
    }
    // An indented follow-up line belongs to the last choice: fold it into
    // that choice's explanation instead of leaving it in the prose.
    if (items.length && /^\s{2,}\S/.test(line)) {
      const last = items[items.length - 1];
      const extra = line.trim().replace(/^[-*]\s+/, "");
      last.detail = last.detail ? `${last.detail} ${extra}` : extra;
      continue;
    }
    kept.push(line);
  }
  if (items.length < 2) return { items: [], stripped: text };
  return { items, stripped: kept.join("\n").trim() };
}

/**
 * Split a choice line into title and explanation. Models write choices as
 * "Title — because…" or "Title: because…"; without a separator the whole
 * line is the title and the popup shows no subline.
 */
export function splitSuggestion(label: string): SuggestionItem {
  const match = /^(.{2,60}?)\s*(?:[—–]{1,2}|-{1,2}|:)\s+(.+)$/.exec(label);
  if (match?.[2]) return { title: match[1].trim(), detail: match[2].trim() };
  return { title: label, detail: "" };
}

/**
 * What accepting a suggestion sends. The person's own line comes first and the
 * suggestion is added under it: cucode adds to a prompt, it does not rewrite
 * one, so a suggestion picked while a draft was half-typed cannot swallow the
 * draft. With nothing typed, the suggestion is the whole prompt.
 */
export function suggestionText(typed: string, prompt: string): string {
  const own = typed.trim();
  return own ? `${own}\n${prompt}` : prompt;
}

export function acceptSuggestion(index: number): void {
  const popup = state.suggestions;
  if (!popup) return;
  const selected = popup.items[index] ?? popup.items[popup.index];
  if (!selected) return;
  const prompt = selected.detail
    ? `${selected.title} — ${selected.detail}`
    : selected.title;
  logAction("suggestion_accepted", { index, text: redactSecrets(prompt, config) });
  state.suggestions = null;
  // What the person typed is theirs: an accepted suggestion is added under it,
  // never swapped in over the top of it. A click on a suggestion row while a
  // draft was in the box used to replace the draft and send someone else's
  // sentence in its place.
  state.input = suggestionText(state.input, prompt);
  state.cursor = state.input.length;
  submit();
}

export function formatConversationForSummary(messages: ChatMessage[]): string {
  return messages
    .map((message) => {
      if (message.role === "assistant") {
        const calls = message.tool_calls
          ? message.tool_calls
              .map((call) => `${call.function.name}(${call.function.arguments})`)
              .join(", ")
          : "";
        return `assistant: ${message.content}${calls ? `\n  tool calls: ${calls}` : ""}`;
      }
      if (message.role === "tool") {
        return `tool ${message.name ?? ""}: ${message.content}`;
      }
      return `${message.role}: ${message.content}`;
    })
    .join("\n\n");
}
/** Cut the live conversation back to an undo target and refill the box. */
export function performUndo(target: UndoTarget, turns: number): void {
  const dropped = state.entries.length - target.entryIndex;
  state.entries = state.entries.slice(0, target.entryIndex);
  state.messages = state.messages.slice(0, target.messageIndex);
  ensureModeNote(state);
  seedSessionEntries(
    state.session.id,
    readSessionEntries(state.session.id).slice(0, -dropped),
  );
  state.suggestions = null;
  state.input = target.prompt;
  state.cursor = target.prompt.length;
  state.tokensUsed = estimateContextTokens(state.messages);
  bumpTranscript();
  saveCurrentSession();
  logAction("undo", { turns, prompt: redactSecrets(target.prompt, config) });
  info(
    `Undid ${turns} turn${turns === 1 ? "" : "s"}; prompt restored to the input box.`,
  );
}

/** Open the big history picker behind a bare /undo; newest turn chosen. */
export function openUndoPopup(): void {
  const turns = undoHistory(state.entries, state.messages);
  if (turns.length === 0) {
    info("Nothing to undo: this conversation has no prompt turns.");
    return;
  }
  state.undoPopup = {
    index: turns.length - 1,
    items: turns.map((turn, i) => ({
      turn: i + 1,
      time: entryClockStamp(state.entries[turn.entryIndex]),
      preview: turn.prompt.replace(/s+/g, " ").trim(),
    })),
  };
  drawNow();
}

export function closeUndoPopup(): void {
  state.undoPopup = null;
  drawNow();
}

export function moveUndoPopup(step: number): void {
  const popup = state.undoPopup;
  if (!popup || popup.items.length === 0) return;
  const n = popup.items.length;
  popup.index = (popup.index + step + n) % n;
  drawNow();
}

/** The history entry under the highlighted picker row. */
export function pickedUndoTarget(): UndoTarget | null {
  const popup = state.undoPopup;
  if (!popup || popup.items.length === 0) return null;
  const turns = undoHistory(state.entries, state.messages);
  return turns[Math.min(popup.index, turns.length - 1)] ?? null;
}

/** Enter on a row: rewind THIS chat to that point and refill the box. */
export function acceptUndoPopup(): void {
  const popup = state.undoPopup;
  const turns = undoHistory(state.entries, state.messages);
  const index = popup ? Math.min(popup.index, turns.length - 1) : -1;
  state.undoPopup = null;
  const target = turns[index];
  if (target) performUndo(target, turns.length - index);
  drawNow();
}

/**
 * f on a row: branch instead of rewinding. A fresh session tab gets the
 * conversation up to the cut (nothing before the point is rewritten, so the
 * provider prefix cache carries over), with the picked prompt in its input
 * box; the original chat continues untouched in its own tab.
 */
export function forkUndoPopup(): void {
  const picked = pickedUndoTarget();
  state.undoPopup = null;
  if (!picked) {
    drawNow();
    return;
  }
  const fork = createState(`${stripControls(state.session.name)} (fork)`);
  fork.entries = state.entries.slice(0, picked.entryIndex);
  fork.messages = state.messages.slice(0, picked.messageIndex);
  fork.mode = state.mode;
  ensureModeNote(fork);
  seedSessionEntries(fork.session.id, fork.entries);
  fork.tokensUsed = estimateContextTokens(fork.messages);
  fork.input = picked.prompt;
  fork.cursor = picked.prompt.length;
  fork.history = [...state.history];
  fork.historyIndex = fork.history.length;
  openTab(fork);
  saveCurrentSession(fork);
  saveTabLayout();
  logAction("session_fork", {
    id: fork.session.id,
    from: state.session.id,
    prompt: redactSecrets(picked.prompt, config),
  });
  info("Forked the conversation at the picked turn; the original stays intact.");
}

// Seam for main.ts: the file index lives here (its refill owner moved in
// ensureFileIndex), while config reloads in main.ts invalidate it.
export function setFileIndex(next: string[] | null): void { fileIndex = next; }
