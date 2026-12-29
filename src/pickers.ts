// Popup surfaces: the resume, model, and jump pickers, the @ file-typeahead,
// next-steps suggestion accepters, and the /undo history popup with its rollbacks.
// Carved from main.ts in the main-split refactor, verbatim; setFileIndex
// is the single seam for the two config-invalidation writes left in main.ts.

import { entryClockStamp, submit } from "./dispatch";
import { startPersonaWizard } from "./commands";
import { applySystemPrompt, createState, ensureModeNote, formatSessionTime, logAction, openTab, restoreSession, restoreTabLayout, saveCurrentSession, saveTabLayout, state, switchInstanceMode, switchPersona, tabIsEmpty, tabs } from "./sessions";
import { listPersonas, type PersonaPickItem } from "./personas";
import { normalizeCucodeMode, type CucodeMode } from "./mode";
import { surfaceFor } from "./surfaces";
import { ChatMessage, estimateContextTokens } from "./api";
import { collectWorkspaceFiles, matchWorkspaceFiles } from "./filematches";
import { saveConfig } from "./config";
import { clearProviderSelection, selectProviderProfile } from "./providerProfiles";
import { redactSecrets } from "./redact";
import { bumpTranscript, drawInputOnly, drawNow, jumpToEntry } from "./render";
import { SessionRecord, findSessions, readAllSessions, readSessionEntries, readTabLayout, seedSessionEntries, sessionsForMode } from "./session";
import { stripControls } from "./text";
import { jumpHistory } from "./jump";
import { SuggestionItem, type Entry, type ModelPopupItem } from "./ui";
import { UndoTarget, undoHistory } from "./undo";
import { config, info, start } from "./main";
import { startDeferredStartupDetection } from "./telemetry";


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

/** Flatten saved provider profiles into the rows shown by the /model picker. */
export function modelPopupItems(): ModelPopupItem[] {
  const items: ModelPopupItem[] = [];
  for (const profile of config.providerProfiles) {
    for (const server of profile.servers) {
      for (const model of server.models) {
        items.push({
          profileId: profile.id,
          serverId: server.id,
          provider: stripControls(profile.name),
          server: stripControls(server.name),
          url: server.url,
          model,
          current: server.url === config.providerUrl && model === config.model,
        });
      }
    }
  }

  // A manually entered model is not necessarily present in any saved profile.
  // Keep it as a selectable row so the picker still opens on the live model.
  if (config.model && !items.some((item) => item.url === config.providerUrl && item.model === config.model)) {
    items.unshift({
      profileId: "manual",
      serverId: "",
      provider: "Current connection",
      server: "Manual",
      url: config.providerUrl,
      model: config.model,
      current: true,
    });
  }
  return items;
}

function initialModelPopupIndex(items: ModelPopupItem[]): number {
  const active = items.findIndex((item) =>
    item.profileId === config.activeProviderProfile &&
    item.serverId === config.activeProviderServer &&
    item.model === config.model,
  );
  if (active >= 0) return active;
  const current = items.findIndex((item) => item.current);
  return current >= 0 ? current : 0;
}

/** Open the saved provider/model picker, highlighting the live model. */
export function openModelPopup(): void {
  const items = modelPopupItems();
  if (items.length === 0) {
    info("No saved provider models. Add one with /provider model add.");
    return;
  }
  state.modelPopup = { items, index: initialModelPopupIndex(items) };
  drawNow();
}

/** Rebuild the rows after provider detection adopts a different model. */
export function refreshModelPopup(): void {
  const popup = state.modelPopup;
  if (!popup) return;
  const items = modelPopupItems();
  if (items.length === 0) {
    closeModelPopup();
    return;
  }
  popup.items = items;
  popup.index = initialModelPopupIndex(items);
  drawNow();
}

export function closeModelPopup(): void {
  state.modelPopup = null;
  drawNow();
}

export function moveModelPopup(step: number): void {
  const popup = state.modelPopup;
  if (!popup || popup.items.length === 0) return;
  const n = popup.items.length;
  popup.index = (popup.index + step + n) % n;
  drawNow();
}

/** Apply the highlighted saved connection, or the current manual connection. */
export function acceptModelPopup(): void {
  const popup = state.modelPopup;
  if (!popup || popup.items.length === 0) {
    closeModelPopup();
    return;
  }
  const item = popup.items[Math.min(popup.index, popup.items.length - 1)];
  state.modelPopup = null;

  let error: string | null = null;
  if (item.profileId === "manual") {
    clearProviderSelection(config);
    config.providerUrl = item.url;
    config.model = item.model;
  } else {
    error = selectProviderProfile(config, item.profileId, item.serverId, item.model);
  }
  if (error) {
    info(error);
    drawNow();
    return;
  }

  saveConfig(config);
  applySystemPrompt(state, true);
  void startDeferredStartupDetection(true);
  info(`Model set to ${config.model} (${item.provider} / ${item.server})`);
  drawNow();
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
  const layout = readTabLayout(process.cwd(), state.cucodeMode);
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
  // Each instance resumes its own kind of conversation: a chat instance never
  // offers the coding agent's sessions, and a code instance never offers a
  // persona's. The records are already separated by their stored surface.
  const sessions = sessionsForMode(readAllSessions(), state.cucodeMode);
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
 * offered as a clickable popup above the input box. A numbered list alone is
 * not a menu: the same shape carries a recap of finished work, a list of
 * findings, or a changelog, and stealing those into a popup turns a statement
 * into a question the model never asked. A run of numbered lines becomes
 * choices only when an explicit question or choice request frames it. A bare
 * label such as "Next steps:" or "Options:" is a heading, not evidence that
 * the user must choose anything. The system prompt asks for at most 4
 * suggestions, so the run is capped at 4 and runs shorter than 2 are no menu
 * at all (a lone numbered line is prose).
 * Indented follow-up lines fold into the choice above them, and the matched
 * lines are removed from `stripped` so the transcript shows the prose only —
 * the choices live in the popup, not twice on screen.
 */
export function parseSuggestions(text: string): { items: SuggestionItem[]; stripped: string } {
  const lines = text.split("\n");
  const numbered = (line: string): RegExpExecArray | null => /^\s*(\d)[.)]\s+(\S.*)$/.exec(line);
  const follow = (line: string): boolean => /^\s{2,}\S/.test(line);
  // A heading alone is not an offer. The user must be asked a question or be
  // given an explicit choice request; a recap such as "Next steps:" followed
  // by tasks for the user to perform stays ordinary prose.
  const offer = (line: string): boolean => {
    const text = line.trim();
    if (!text) return false;
    if (text.includes("?")) return true;
    return /\b(?:choose|pick|which|what (?:would|do) you|how should|should i|want me to|would you|tell me)\b/i.test(
      text,
    );
  };

  const items: SuggestionItem[] = [];
  let from = -1;
  let to = -1;
  for (let i = 0; i < lines.length; i++) {
    if (!numbered(lines[i])) continue;
    // The framing line: the nearest preceding non-blank line that is not
    // itself part of this numbered run.
    let intro = i - 1;
    while (intro >= 0 && !lines[intro].trim()) intro--;
    if (intro < 0 || numbered(lines[intro]) || !offer(lines[intro])) continue;
    // An offered list: consume up to four choices with their indented
    // follow-ups.
    let j = i;
    while (j < lines.length && items.length < 4) {
      const m = numbered(lines[j]);
      if (m?.[2]) {
        items.push(splitSuggestion(m[2].replace(/\*\*/g, "").trim()));
        j++;
        continue;
      }
      if (items.length && follow(lines[j])) {
        const last = items[items.length - 1];
        const extra = lines[j].trim().replace(/^[-*]\s+/, "");
        last.detail = last.detail ? `${last.detail} ${extra}` : extra;
        j++;
        continue;
      }
      break;
    }
    if (items.length >= 2) {
      from = i;
      to = j;
      break;
    }
    // Two numbered lines never came: the list was prose after all.
    items.length = 0;
  }
  if (from < 0) return { items: [], stripped: text };
  const stripped = [...lines.slice(0, from), ...lines.slice(to)].join("\n").trim();
  return { items, stripped };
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
/** Open /jump with every visible user-message entry in the session log. */
export function openJumpPopup(): void {
  const logged = readSessionEntries(state.session.id);
  // The log is authoritative for older, paged-out entries. Fall back to the
  // live window when a filesystem log could not be written.
  const entries: Entry[] = logged.length ? logged : state.entries;
  const base = logged.length ? 0 : state.pagedBase;
  const targets = jumpHistory(entries).map((target) => ({
    ...target,
    entryIndex: target.entryIndex + base,
  }));
  if (targets.length === 0) {
    info("No user messages in this session.");
    return;
  }
  state.jumpPopup = {
    index: targets.length - 1,
    items: targets.map((target, index) => ({
      entryIndex: target.entryIndex,
      turn: index + 1,
      time: entryClockStamp({ kind: "user", text: target.prompt, t: target.time }),
      preview: target.prompt.replace(/\s+/g, " ").trim(),
    })),
  };
  drawNow();
}

export function closeJumpPopup(): void {
  state.jumpPopup = null;
  drawNow();
}

export function moveJumpPopup(step: number): void {
  const popup = state.jumpPopup;
  if (!popup || popup.items.length === 0) return;
  const n = popup.items.length;
  popup.index = (popup.index + step + n) % n;
  drawNow();
}

/** Enter/click on a row: scroll to that message without rewinding the chat. */
export function acceptJumpPopup(): void {
  const popup = state.jumpPopup;
  if (!popup || popup.items.length === 0) {
    closeJumpPopup();
    return;
  }
  const item = popup.items[Math.min(popup.index, popup.items.length - 1)];
  state.jumpPopup = null;
  if (jumpToEntry(item.entryIndex)) {
    logAction("jump", { entryIndex: item.entryIndex, prompt: redactSecrets(item.preview, config) });
    info(`Jumped to message ${item.turn}.`);
  } else {
    info("Could not find that message in this session.");
  }
  drawNow();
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

// --- Persona chooser ---------------------------------------------------
// Picking Chat must end with a name on the screen, not with a default persona
// chosen behind the user's back. The chooser is therefore a stage of the start
// window (same band, no wordmark), and mid-session it renders the same panel
// rather than a different kind of surface.

/** The rows the chooser offers: every saved persona, then the create row. */
function personaPickItems(): PersonaPickItem[] {
  const saved = listPersonas().map((profile) => ({
    name: profile.name,
    archetype: profile.archetype,
    current: profile.name === state.persona,
  }));
  return [...saved, { name: saved.length ? "New persona" : "First persona", archetype: "", isNew: true }];
}

/** Open the chooser over the surface that asked for it. Whoever answers now
 *  wears the marker and starts highlighted, so Enter on the offered list keeps
 *  the current persona instead of silently promoting the first row. */
export function openPersonaPick(fromStart: boolean): void {
  const items = personaPickItems();
  state.personaPick = { index: Math.max(0, items.findIndex((item) => item.current)), fromStart, items };
  state.input = "";
  state.cursor = 0;
  state.slashCycle = null;
  drawNow();
}

/** Move the marker; the create row is a row like any other. */
export function movePersonaPick(step: number): void {
  const pick = state.personaPick;
  if (!pick || pick.items.length === 0) return;
  const n = pick.items.length;
  pick.index = (pick.index + step + n) % n;
  drawNow();
}

/** Choose the highlighted row: a persona enters chat as that person, the
 *  create row hands the name over to the wizard. */
export function acceptPersonaPick(index?: number): void {
  const pick = state.personaPick;
  if (!pick) return;
  const at = Math.min(Math.max(0, index ?? pick.index), pick.items.length - 1);
  const item = pick.items[at];
  state.personaPick = null;
  if (!item) return;
  if (item.isNew) {
    startPersonaWizard("");
    return;
  }
  switchPersona(state, item.name);
}

/** Esc: the chooser closes and the mode chooser is back where it was. */
export function cancelPersonaPick(): void {
  const pick = state.personaPick;
  if (!pick) return;
  state.personaPick = null;
  state.startScreen = pick.fromStart;
  state.startScreenResume = pick.fromStart && state.startScreenResume;
  drawNow();
}

/**
 * Enter a surface, restoring what this folder had open in it.
 *
 * The mode is a property of the whole instance, not of one tab: choosing Chat
 * loads the folder's chat strip (or a single fresh chat when there is none), and
 * the code strip waits under its own key until it is chosen. Chat never opens on
 * its own terms: whoever chooses it is asked who should answer first, even when
 * a persona is already active — the chooser is the door to the surface.
 */
export function chooseCucodeMode(mode: CucodeMode): void {
  const nextMode = normalizeCucodeMode(mode);
  if (state.cucodeMode !== nextMode) switchInstanceMode(nextMode);
  else {
    state.startScreen = false;
    state.startScreenResume = false;
    // The startup placeholder carries no conversation, so choosing the surface
    // already in hand must still load this folder's saved strip for it. A strip
    // already restored behind the chooser (e.g. chat after Esc) is left alone:
    // restoreTabLayout fills tabs[0] and would duplicate the open tabs.
    if (tabs.length === 1 && tabIsEmpty(tabs[0])) restoreTabLayout(nextMode, false);
  }
  const surface = surfaceFor(nextMode);
  if (surface?.onChoose) {
    surface.onChoose(state);
    return;
  }
  drawNow();
}

// Seam for main.ts: the file index lives here (its refill owner moved in
// ensureFileIndex), while config reloads in main.ts invalidate it.
export function setFileIndex(next: string[] | null): void { fileIndex = next; }