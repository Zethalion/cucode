// Session and tab-strip hub: the live tabs/state/activeTab/tabScroll
// bindings (only this module rebinds them), tab lifecycle, session
// save/restore/titling, layout persistence and the shared logging seam.
// Carved from main.ts in phase 10 of the main-split refactor, verbatim;
// cursorBlinkOn deliberately stays in main (its writers live there).

import { estimateContextTokens, streamChat, systemMessage } from "./api";
import { config } from "./config";
import { actionCall, debugCall } from "./debug";
import { setPendingClick, setSelection } from "./input";
import { MemoryRow, getMemory, setMemorySource } from "./memory";
import { profileById } from "./modelProfiles";
import { addEntry, bumpTranscript, cols, drawNow, rows } from "./render";
import { SessionRecord, appendSessionLog, clearSessionEntries, createSession, isDefaultSessionName, normalizeEntry, readSessionById, readSessionSnapshot, readTabLayout, saveSession, saveSessionSnapshot, seedSessionEntries, titleExcerpt, writeTabLayout } from "./session";
import {
  discoverProjectDocs,
  ensureProjectDocsNoteMessages,
  projectDocsNoteText,
  projectDocsSnapshot,
  renderProjectDocsBlock,
} from "./projectdocs";
import { AgentMode, CucodeMode, ensureModeNoteMessages, normalizeCucodeMode, normalizeMode } from "./mode";
import { ensureDefaultPersona, getPersona, personaMemoryScope, personaSystemPrompt } from "./plugins/personaProfiles";
import { applyMemoryStore, type MemoryStore } from "./memoryscope";
import { disabledToolNames } from "./tools";
import { stripControls } from "./text";
import { allToolDefinitions } from "./menu";
import { invokePluginHook, pluginPromptText, pluginSessionViews, surfaceFor } from "./surfaces";
import { killShellJob, killWorkerJob, shellJobs, workerJobs } from "./turn";
import { TabInfo, shellJobLabel, subagentLabel, tabWindow } from "./ui";
import type { AppState } from "./main";
import { info, start } from "./main";


export let nextTabUid = 1;

/** A fresh conversation state; each browser-style tab owns exactly one. */
export function createState(name?: string, startScreen = false): AppState {
  const st: AppState = {
    uid: nextTabUid++,
    mode: "build",
    cucodeMode: "code",
    persona: null,
    startScreen,
    startScreenResume: false,
    startScreenIndex: 0,
    personaWizard: null,
    personaPick: null,
    entries: [],
    messages: [systemMessage(config.systemPrompt)],
    tokensUsed: 0,
    speed: null,
    speedLive: null,
    speedSession: null,
    genTokensTotal: 0,
    inferMsTotal: 0,
    speedCommitted: false,
    speedFromEngine: false,
    prefillSpeed: null,
    stepIndex: 0,
    requestStartAt: null,
    streaming: false,
    scrollOffset: 0,
    overwrite: false,
    queue: [],
    input: "",
    cursor: 0,
    history: [],
    historyIndex: 0,
    draft: null,
    slashCycle: null,
    statsPopup: false,
    sessionView: "chat",
    turnSamples: [],
    session: createSession(name),
    menu: null,
    confirm: null,
    askUser: null,
    modelPause: null,
    resumePending: false,
    resumeAfterTurn: false,
    projectDocsText: "",
    filePopup: null,
    slashPopup: null,
    suggestions: null,
    imagePopup: null,
    sessionPopup: null,
    modelPopup: null,
    jumpPopup: null,
    undoPopup: null,
    abort: null,
    firstTokenAt: null,
    outputTokens: 0,
    promptTokens: 0,
    memoryPopup: null,
    promptEdit: null,
    mcpToolsFor: null,
    mcpManageFor: null,
    mcpForm: null,
    entriesRev: 0,
    pagedBase: 0,
    compacting: false,
    compactFailedAt: 0,
    escPending: false,
    pendingShell: [],
    jobView: null,
    jobViewKind: "shell",
    evictFloor: 0,
    titleState: name?.trim() ? "manual" : "default",
    titlePending: false,
    titleAtExchanges: 0,
    memoryBlockIds: null,
    sessionMemoryIds: [],
    outsideGrants: [],
    outsideDeniedAll: false,
    outsideNoticed: [],
  };
  st.tokensUsed = estimateContextTokens(st.messages);
  return st;
}

// Open tabs: each holds a full AppState. `state` always points at the active
// one; async turn code captures its own tab (`st`) so background tabs keep
// receiving their streams after a switch.
export const tabs: AppState[] = [createState(undefined, true)];
export let activeTab = 0;
// First visible tab when the header strip overflows the terminal width;
// the ◀/▶ arrows move it. Pure view state, shared by all tabs.
export let tabScroll = 0;
// First visible tab on the extended session bar when that strip overflows.
export let sessionTabScroll = 0;
// Seam for input.ts: the header wheel lives over there, the scroll offset
// belongs to the tab strip here.
export function setTabScroll(next: number): void { tabScroll = next; }
export function setSessionTabScroll(next: number): void { sessionTabScroll = next; }
export let state: AppState = tabs[activeTab];

// Startup may restore a session without spending a model request. The first
// actual user prompt opens the gate for title refinement and provider probes.
export let hasUserPrompted = false;
export function markUserPromptStarted(): void {
  hasUserPrompted = true;
}

/**
 * Point the memory module at the store this tab speaks with: the folder's own
 * database for a coding session, the persona's file for a persona that keeps
 * its memories here, the shared store otherwise. Called wherever the live tab
 * or its persona changes, and always before the system prompt is rebuilt, so
 * the injected memory block and the remember tool can never disagree about
 * which brain is in use.
 */
export function syncMemoryStore(st: AppState = state): MemoryStore {
  return applyMemoryStore(st.cucodeMode, st.persona ? getPersona(st.persona) : null);
}

syncMemoryStore();
setMemorySource(state.session.name);
applySystemPrompt();
// Session auto-naming state lives on each tab (AppState.titleState): "default"
// = still the generated timestamp name, "heuristic" = titled from the first
// prompt (a model call may refine it), "model" = titled by the model,
// "manual" = user renamed it (auto stops).

// Memory tools are an internal mechanism: their calls/results stay in the message
// history the model sees, but are never rendered in the user-facing transcript.
export const MEMORY_TOOLS = new Set(["remember", "recall"]);

// Call-argument blobs longer than this render as a collapsed box (matching the
// tool-result boxes' FILE_BOX_MAX_LINES preview budget) instead of flooding the
// transcript with e.g. a 200-line write_file content argument.
export const CALL_BOX_LINE_LIMIT = 8;

export function logAction(event: string, data?: unknown): void {
  actionCall(event, data);
  appendSessionLog(state.session.id, event, data);
}

/**
 * The system prompt: the config prompt plus the cross-session memory block.
 * Once a session is running this text is FROZEN (see applySystemPrompt): it
 * is the head of the provider's prompt prefix, and any byte change to it
 * invalidates the whole KV cache, forcing a full re-prefill. The block is
 * therefore rendered at session start and re-rendered only when a
 * compaction rewrites the conversation anyway (or an explicit user command
 * like /system or a config save asks for it). Reloads use
 * applySystemPromptAfterReload to put the refreshed prompt at the tail instead.
 *
 * The block is a session-start snapshot: the first render arms the tab with
 * the ids present in the store, and every later re-render draws only from
 * those ids. Memories created while the tab lives never enter the block —
 * they land at the end of the chat instead (memorySavedThisSession).
 */
/**
 * Expensive prompt inputs (memory store query, skills frontmatter scan, tool
 * and profile lookups) computed once for a caller that re-applies the system
 * prompt across many tabs. systemPromptText uses them when supplied, so a
 * multi-tab config reload pays for each scan once instead of per tab.
 */
export interface PromptBlocks {
  disabledTools?: string[];
  profileAddendum?: string;
  projectDocsBlock?: string;
}

export function precomputePromptBlocks(): PromptBlocks {
  return {
    disabledTools: disabledToolNames(config),
    profileAddendum: profileById(config.modelProfileId)?.addendum ?? "",
    projectDocsBlock: renderProjectDocsBlock(discoverProjectDocs(process.cwd())),
  };
}

export function systemPromptText(st: AppState, precomputed?: PromptBlocks): string {
  const surface = surfaceFor(st.cucodeMode);
  if (surface?.systemPrompt) {
    const built = surface.systemPrompt(st, config, precomputed);
    const pluginText = pluginPromptText(st.cucodeMode, st, config);
    return pluginText ? `${built}\n\n${pluginText}` : built;
  }

  let text = config.systemPrompt;
  const memoryBlock = pluginPromptText(st.cucodeMode, st, config, { only: "memory" });
  if (memoryBlock) text = `${text}\n\n${memoryBlock}`;
  // Project instruction files (AGENTS.md rules + HANDOVER.md work state) ride
  // right after the skills index. Only while the head is still rewritable:
  // syncProjectDocs moves later changes to a tail system message instead.
  const docsBlock =
    precomputed?.projectDocsBlock ??
    (config.projectDocsEnabled ? renderProjectDocsBlock(discoverProjectDocs(process.cwd())) : "");
  if (docsBlock) text = `${text}\n\n${docsBlock}`;
  // A tool the user switched off is simply absent from the request's tool
  // array, but the base prompt still names tools by name (glob/grep, edit_file,
  // the memory and skill tools). Say which ones are gone so the model does not
  // keep planning around a tool it can no longer call.
  const toolsOff = precomputed?.disabledTools ?? disabledToolNames(config);
  if (toolsOff.length) {
    text = `${text}\n\nSwitched off in settings, unavailable this session: ${toolsOff.join(", ")} — the tool calls do not exist, work without them.`;
  }
  const profileAddendum = precomputed
    ? precomputed.profileAddendum ?? ""
    : profileById(config.modelProfileId)?.addendum ?? "";
  if (profileAddendum) text = `${text}\n\n${profileAddendum}`;
  const pluginText = pluginPromptText(st.cucodeMode, st, config, { except: "memory" });
  if (pluginText) text = `${text}\n\n${pluginText}`;
  return text;
}

/** One-line chat notice for a memory saved during the session. */
export function memoryChatNote(row: MemoryRow): string {
  return `[memory #${row.id} saved this session: ${row.content.replace(/\s+/g, " ").trim()}]`;
}

/**
 * A memory was created while this tab lives: record it so the frozen prompt
 * block never absorbs it, and (for paths the model has not already seen,
 * like /memory add) land a notice at the end of the chat. The remember tool
 * result already sits in the transcript, so it only needs the record.
 */
export function memorySavedThisSession(st: AppState, row: MemoryRow, announce = true): void {
  if (!st.sessionMemoryIds.includes(row.id)) st.sessionMemoryIds.push(row.id);
  if (!announce) return;
  const text = memoryChatNote(row);
  addEntry({ kind: "tool", text }, st);
  st.messages.push({ role: "user", content: text });
}

/**
 * Rewrite a tab's system message — but only while it is safe for the
 * provider's prefix cache. Once the conversation has any user turn, the
 * system message is frozen unless the caller passes `force` (explicit user
 * actions and compaction rebuilds, where a re-prefill happens anyway).
 */
export function applySystemPrompt(
  st: AppState = state,
  force = false,
  precomputed?: PromptBlocks,
): void {
  if (!force && st.messages.some((message) => message.role === "user")) return;
  const head = systemPromptText(st, precomputed);
  // An identical head is not a change. The provider's prefix cache is keyed on
  // bytes and the bytes did not move, so rewriting the object would only drop
  // this tab's per-message token cache and force a re-estimate.
  if (st.messages[0]?.content === head) return;
  st.messages[0] = systemMessage(head);
  st.tokensUsed = estimateContextTokens(st.messages);
}

/** Marker carried by the tail message that announces a reload prompt update. */
const RELOAD_PROMPT_NOTE = "System prompt reloaded:";

/**
 * Apply a config/plugin reload without moving the cached prefix. Once the
 * conversation has a user turn, the original head stays byte-identical and
 * the complete refreshed prompt rides as a system message at the tail. A
 * reload before the first user turn can still rewrite the head normally.
 * Repeated reloads replace an immediately preceding reload prompt instead of
 * stacking duplicate copies; a later turn simply gets a fresh tail message.
 */
export function applySystemPromptAfterReload(
  st: AppState = state,
  precomputed?: PromptBlocks,
): void {
  if (!st.messages.some((message) => message.role === "user")) {
    applySystemPrompt(st, true, precomputed);
    return;
  }
  const head = systemPromptText(st, precomputed);
  const note = `${RELOAD_PROMPT_NOTE}\n\n${head}`;
  const last = st.messages[st.messages.length - 1];
  if (last?.role === "system" && String(last.content).startsWith(RELOAD_PROMPT_NOTE)) {
    if (String(last.content) === note) return;
    st.messages[st.messages.length - 1] = systemMessage(note);
  } else {
    st.messages.push(systemMessage(note));
  }
  st.tokensUsed = estimateContextTokens(st.messages);
}

/** Marker carried by the tail message that announces mid-session tool switches. */
const TOOL_SWITCH_NOTE = "Tool switches changed this session:";

/**
 * Apply a saved settings commit without disturbing the provider's cached
 * prefix when the only change is a tool switch. Once the conversation has
 * started, the head system message is frozen; a tool toggle then rides to
 * the model as a system message appended at the end of the conversation
 * instead, where the current availability is what it reads last. If
 * anything else inside the head moved (base prompt, memory block, skills
 * index, profile addendum), the prefix is being rebuilt anyway, so the
 * head absorbs the new state - tool line included - and no tail message
 * is added. A repeated toggle replaces the previous tail message rather
 * than stacking another.
 */
export function applySavedSettingsPrompt(st: AppState, wasOff: string[]): void {
  const nowOff = disabledToolNames(config);
  const enabled = wasOff.filter((name) => !nowOff.includes(name));
  const disabled = nowOff.filter((name) => !wasOff.includes(name));
  const headBefore = String(st.messages[0]?.content ?? "");
  const headNow = systemPromptText(st);
  // Inert save: neither the head nor the tool availability moved.
  if (headNow === headBefore && !enabled.length && !disabled.length) return;
  const stripToolLine = (text: string): string =>
    text
      .split(String.fromCharCode(10))
      .filter((line) => !line.startsWith("Switched off in settings"))
      .join(String.fromCharCode(10))
      .trimEnd(); // the removed line's blank separator must not fake a diff
  const started = st.messages.some((message) => message.role === "user");
  const headMoved = headNow !== headBefore;
  if (!started || (headMoved && stripToolLine(headNow) !== stripToolLine(headBefore))) {
    // Rebuild path: conversation not started yet (the head is free), or
    // something beyond the tool line moved inside it - the rebuild absorbs
    // the tool state too, so no tail message rides along.
    if (headMoved) applySystemPrompt(st, true);
    return;
  }
  // Tool-free surfaces carry no tool availability line, so tool-state changes
  // need no tail note.
  const surface = surfaceFor(st.cucodeMode);
  if (surface?.toolSwitches === false) return;
  const parts: string[] = [];
  if (enabled.length) parts.push(`now available: ${enabled.join(", ")}`);
  if (disabled.length)
    parts.push(`switched off, the tool calls do not exist: ${disabled.join(", ")}`);
  if (!parts.length) return;
  const note = `${TOOL_SWITCH_NOTE} ${parts.join("; ")}.`;
  const last = st.messages[st.messages.length - 1];
  if (last && last.role === "system" && String(last.content).startsWith(TOOL_SWITCH_NOTE)) {
    st.messages[st.messages.length - 1] = systemMessage(note);
  } else {
    st.messages.push(systemMessage(note));
  }
  st.tokensUsed = estimateContextTokens(st.messages);
}

/**
 * Keep the tail mode note in sync with the tab's mode without touching the
 * head system prompt. Build mode with no note ever appended is the default
 * state and needs nothing; plan mode always carries a note, and a stale note
 * from an earlier mode is replaced by the current one (a repeated switch
 * replaces the tail note instead of stacking another).
 */
export function ensureModeNote(st: AppState = state): void {
  const surface = surfaceFor(st.cucodeMode);
  if (surface?.agentModes === false) return;
  if (ensureModeNoteMessages(st.messages, st.mode)) {
    st.tokensUsed = estimateContextTokens(st.messages);
  }
}

/**
 * Sync the workspace's AGENTS.md / HANDOVER.md into this tab, following the
 * prompt-cache rules exactly. While the session has no user turn yet the head
 * is still rewritable, so a change (or a first discovery) is absorbed into the
 * system message before the first prompt goes out - the same window
 * thinking-level detection uses. Once the conversation started the head is
 * frozen, so a change rides to the model as a system message appended at the
 * end of the conversation instead (the mode/tool-switch tail pattern): adds
 * only at the tail, never disturbs the cached prefix. The comparison is a
 * content snapshot per tab; run it at turn start and after /system-style
 * rebuilds. Returns true when anything was ingested or refreshed.
 */
export function syncProjectDocs(st: AppState = state): boolean {
  const enabled = st.cucodeMode === "code" && config.projectDocsEnabled;
  const docs = enabled ? discoverProjectDocs(process.cwd()) : [];
  const snapshot = projectDocsSnapshot(docs);
  if (snapshot === st.projectDocsText) return false;
  st.projectDocsText = snapshot;
  if (!st.messages.some((message) => message.role === "user")) {
    // Fresh session: the block belongs in the head, before any prompt ships.
    // (An empty block rebuilds an identical head; applySystemPrompt skips it.)
    applySystemPrompt(st, true);
    return true;
  }
  // Conversation started: the head is frozen, so the current file set rides as
  // a tail system message - or an existing note is dropped when the files went
  // away (deleted, knob off, or the tab moved to chat mode).
  if (
    ensureProjectDocsNoteMessages(
      st.messages,
      projectDocsNoteText(docs),
    )
  ) {
    st.tokensUsed = estimateContextTokens(st.messages);
    return true;
  }
  return false;
}

/**
 * Switch this tab between plan (read-only) and build (read-write). The head
 * system prompt is never rewritten — the provider's cached prefix stays
 * byte-identical — and the model learns of the mode from a system message
 * appended at the end of the conversation instead. The mode is saved with the
 * session so a resume keeps it.
 */
export function switchMode(st: AppState = state, mode: AgentMode): void {
  if (st.cucodeMode === "chat") {
    info("Plan/build modes belong to code mode. Use /code to return to the coding agent.");
    return;
  }
  if (st.mode === mode) {
    info(`Mode already ${mode} (${mode === "plan" ? "read-only" : "read-write"}).`);
    return;
  }
  st.mode = mode;
  ensureModeNote(st);
  logAction("mode_switch", { mode });
  saveCurrentSession(st);
  info(`Mode switched to ${mode} (${mode === "plan" ? "read-only" : "read-write"}).`);
  drawNow();
}

/** Start a clean conversation without discarding the previous saved session. */
export function resetConversationForMode(st: AppState): void {
  st.session = createSession();
  st.entries = [];
  st.messages = [systemMessage("")];
  st.tokensUsed = 0;
  st.enginePrompt = undefined;
  st.history = [];
  st.historyIndex = 0;
  st.draft = null;
  st.queue = [];
  st.pendingShell = [];
  st.scrollOffset = 0;
  st.pagedBase = 0;
  st.titleState = "default";
  st.titlePending = false;
  st.titleAtExchanges = 0;
  st.memoryBlockIds = null;
  st.sessionMemoryIds = [];
  st.sessionView = "chat";
  st.jobView = null;
  st.jobViewKind = "shell";
  st.statsPopup = false;
  st.suggestions = null;
}

/** Switch the top-level surface between the existing coding agent and chat. */
export function switchCucodeMode(st: AppState = state, mode: CucodeMode): void {
  const wasStartScreen = st.startScreen;
  const resumeStartScreen = wasStartScreen && st.startScreenResume;
  const previousMode = st.cucodeMode;
  st.startScreen = false;
  st.startScreenResume = false;
  st.personaWizard = null;
  st.personaPick = null;
  if (!wasStartScreen && st.cucodeMode === mode) {
    info(`Already in ${mode} mode.`);
    drawNow();
    return;
  }
  // A restored session behind the chooser is already in the requested mode.
  // Dismissing the chooser must not reset its conversation or create a twin.
  if (resumeStartScreen && previousMode === mode) {
    drawNow();
    return;
  }
  if ((!wasStartScreen || resumeStartScreen) && !tabIsEmpty(st)) saveCurrentSession(st);
  const nextMode = normalizeCucodeMode(mode);
  st.cucodeMode = nextMode;
  const surface = surfaceFor(nextMode);
  surface?.onEnter?.(st);
  syncMemoryStore(st);
  resetConversationForMode(st);
  applySystemPrompt(st, true);
  saveCurrentSession(st);
  logAction("cucode_mode_switch", { mode: nextMode, persona: st.persona });
  info(surface?.enterMessage?.(st) ?? `${surface?.label ?? nextMode} active.`);
  invokePluginHook("modeSwitch", { state: st, mode: nextMode });
  drawNow();
}

/** Activate a persona in a fresh chat conversation. */
export function switchPersona(st: AppState = state, name: string): boolean {
  const surface = surfaceFor(st.cucodeMode) ?? surfaceFor("chat");
  if (surface?.activatePersona) return surface.activatePersona(st, name);
  const profile = getPersona(name);
  if (!profile) {
    info(`No persona named "${name}". Use /nick:${name} to create it.`);
    return false;
  }
  if (st.cucodeMode !== "chat") {
    switchInstanceMode("chat");
    st = state;
  }
  st.startScreen = false;
  st.startScreenResume = false;
  st.personaPick = null;
  if (st.persona === profile.name) {
    info(`Persona "${profile.name}" is already active.`);
    drawNow();
    return true;
  }
  if (!tabIsEmpty(st)) saveCurrentSession(st);
  st.persona = profile.name;
  syncMemoryStore(st);
  resetConversationForMode(st);
  applySystemPrompt(st, true);
  saveCurrentSession(st);
  logAction("persona_switch", { persona: profile.name, archetype: profile.archetype });
  info(`Persona "${profile.name}" active (${profile.archetype}).`);
  drawNow();
  return true;
}

/** Re-arm the memory injection after a compaction (manual or automatic). */
export function memoryReinjectAfterCompact(st: AppState): void {
  // The conversation was just rewritten, so the prefix cache is gone
  // regardless: rebuild the system message with the current store. The
  // block stays the session-start snapshot (memoryBlockIds); memories the
  // tab created since then are re-landed at the end of the compacted
  // conversation, where the summary rewrite would otherwise have eaten
  // them.
  applySystemPrompt(st, true);
  ensureModeNote(st);
  const notes = st.sessionMemoryIds
    .map((id) => getMemory(id))
    .filter((row): row is MemoryRow => row !== null)
    .map(memoryChatNote);
  if (!notes.length) return;
  const text = notes.join("\n");
  addEntry({ kind: "tool", text }, st);
  st.messages.push({ role: "user", content: text });
}

/**
 * When compactShowSummary is on, show the generated summary in the chat as
 * a collapsible box (the model always receives it either way). Empty on
 * skipped or fallback compactions, so nothing is shown then.
 */
export function showCompactionSummary(st: AppState, summary: string): void {
  if (!summary || !config.compactShowSummary) return;
  addEntry(
    {
      kind: "info",
      text: summary,
      fileRead: true,
      toolName: "compaction",
      collapsed: true,
    },
    st,
  );
}

/** Shared tail for every memory mutation: refresh the prompt, log it, tell the user. */
export function memoryChanged(summary: string, detail?: unknown): void {
  applySystemPrompt();
  scheduleSaveCurrentSession();
  logAction("memory_change", { change: summary, detail });
  debugCall(config, "memory", "change", { change: summary, detail });
}

export function saveCurrentSession(st: AppState = state): void {
  saveSession(sessionRecordFor(st));
}

/** The session record exactly as it would be written now, without writing it. */
export function sessionRecordFor(st: AppState = state): SessionRecord {
  const updatedAt = new Date().toISOString();
  const record: SessionRecord = {
    id: st.session.id,
    name: st.session.name,
    createdAt: st.session.createdAt,
    updatedAt,
    model: config.model,
    providerUrl: config.providerUrl,
    tokensUsed: st.tokensUsed,
    genTokensTotal: st.genTokensTotal,
    inferMsTotal: st.inferMsTotal,
    messages: st.messages,
    entries: st.entries,
    pagedBase: st.pagedBase,
    history: st.history,
    queue: st.queue,
    titleState: st.titleState,
    mode: st.mode,
    cucodeMode: st.cucodeMode,
    persona: st.persona,
    suggestions: st.suggestions,
    resumePending: st.resumePending === true,
  };

  st.session.updatedAt = updatedAt;
  return record;
}

/**
 * Copy the live record to the pre-compaction snapshot path (see
 * session.sessionSnapshotPath) just before a compaction rewrites the message
 * window. Compaction saves immediately, so without this the cut becomes the
 * durable session and the deleted wire history is unrecoverable.
 */
export function saveCompactSnapshot(st: AppState = state): void {
  saveSessionSnapshot(sessionRecordFor(st));
}

/**
 * `/compact restore`: put the wire history back from the pre-compaction copy.
 * Only `messages` rewinds: the transcript window and its paging offsets keep
 * running forward, because the append-only entry log was never trimmed by the
 * compaction, so rewinding those rows too would print them twice.
 */
export function restoreCompactSnapshot(st: AppState = state): boolean {
  if (st.streaming || st.compacting) return false;
  const snapshot = readSessionSnapshot(st.session.id);
  if (!snapshot) return false;
  st.messages = snapshot.messages.length
    ? snapshot.messages
    : [systemMessage(config.systemPrompt)];
  st.messages[0] = systemMessage(systemPromptText(st));
  // The head just rebuilt carries the current project docs: seed the snapshot
  // so the first prompt after a compact-snapshot restore does not also stack a
  // tail note for files the head already holds.
  st.projectDocsText = config.projectDocsEnabled
    ? projectDocsSnapshot(discoverProjectDocs(process.cwd()))
    : "";
  ensureModeNote(st);
  st.tokensUsed = estimateContextTokens(st.messages);
  st.enginePrompt = undefined;
  st.compactFailedAt = 0;
  saveCurrentSession(st);
  logAction("compact_restore", { id: st.session.id, messages: st.messages.length });
  return true;
}

// Debounced session saves. Turn boundaries, memory changes, and config
// reloads each end with a full-record write, but the disk copy may lag a
// quarter second behind the tab without anyone noticing; bursts (reload
// touching every tab, prompt + turn tail) collapse into one write. Exit
// paths still save synchronously, and flushPendingSaves() drains the set
// first so a scheduled write is never lost to the exit.
const pendingSaveTabs = new Set<AppState>();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

export function scheduleSaveCurrentSession(st: AppState = state): void {
  pendingSaveTabs.add(st);
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    flushPendingSaves();
  }, 250);
  saveTimer.unref?.();
}

export function flushPendingSaves(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!pendingSaveTabs.size) return;
  const due = [...pendingSaveTabs];
  pendingSaveTabs.clear();
  for (const st of due) saveCurrentSession(st);
}

export function restoreSession(record: SessionRecord, st: AppState = state): void {
  st.session = {
    id: record.id,
    name: stripControls(record.name),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
  // The persisted state keeps auto-titling alive across resumes: a session
  // the model titled keeps tracking the conversation. Legacy records predate
  // the field: a still-unnamed session that already has conversation is
  // upgraded to "heuristic" so the titler names it from its recent exchanges
  // (previously such sessions stayed timestamp-named forever, because the
  // prompt-cut title only ever fired on a session's very first prompt).
  st.titleState =
    record.titleState ?? (isDefaultSessionName(record.name) ? "default" : "manual");
  if (st.titleState === "default" && record.messages.some((m) => m.role === "user")) {
    st.titleState = "heuristic";
  }

  st.mode = normalizeMode(record.mode);
  st.cucodeMode = normalizeCucodeMode(record.cucodeMode);
  const surface = surfaceFor(st.cucodeMode);
  st.persona = surface?.restorePersona?.(record) ?? null;
  // Before the system message is rebuilt: the prompt's memory block must come
  // from the store this session speaks with, not from whichever tab was live.
  syncMemoryStore(st);
  st.startScreen = false;
  st.startScreenResume = false;
  st.personaWizard = null;
  st.personaPick = null;
  st.memoryBlockIds = null;
  st.sessionMemoryIds = [];
  st.messages = record.messages.length
    ? record.messages
    : [systemMessage(config.systemPrompt)];
  // A stop that was still awaiting resume when the session was saved keeps its
  // empty-Enter affordance across restarts. The flag is only trusted while the
  // wire still ends where a resume can pick it up: an assistant partial (with
  // or without dangling tool calls) or a tool result the model never answered.
  // Anything else means it went stale.
  const lastWireRole = record.messages[record.messages.length - 1]?.role;
  st.resumePending =
    record.resumePending === true &&
    (lastWireRole === "assistant" || lastWireRole === "tool");
  // The saved system message is a snapshot; memory may have moved on since it was written.
  st.messages[0] = systemMessage(systemPromptText(st));
  if (surface?.agentModes !== false) ensureModeNote(st);
  if (st === state) setMemorySource(record.name);
  const restoredEntries = record.entries.map(normalizeEntry);
  st.entries = restoredEntries;
  st.pagedBase = record.pagedBase ?? 0;
  if (st.pagedBase === 0 && restoredEntries.length) {
    // Pre-windowing session: the record holds the full history, so seed the
    // append-only log from it; eviction can then page everything back.
    seedSessionEntries(record.id, restoredEntries);
  }
  bumpTranscript(st);
  st.history = record.history;
  st.queue = record.queue;
  st.tokensUsed = record.tokensUsed || estimateContextTokens(st.messages);
  st.speed = null;
  st.speedLive = null;
  st.prefillSpeed = null;
  // The session's throughput statistic survives a resume: the totals are
  // persisted with the record, so the status bar keeps showing the average
  // over everything this session has generated.
  st.genTokensTotal = record.genTokensTotal ?? 0;
  st.inferMsTotal = record.inferMsTotal ?? 0;
  st.speedCommitted = false;
  st.speedFromEngine = false;
  st.speedSession =
    st.inferMsTotal > 0 ? st.genTokensTotal / (st.inferMsTotal / 1000) : null;
  st.streaming = false;
  st.scrollOffset = 0;
  st.jobView = null;
  st.jobViewKind = "shell";
  st.statsPopup = false;
  st.sessionView = "chat";
  st.historyIndex = st.history.length;
  st.draft = null;
  st.filePopup = null;
  st.sessionPopup = null;
  st.modelPopup = null;
  st.jumpPopup = null;
  st.undoPopup = null;
  // The next-steps box survives a resume when it was still open at close:
  // the record carries it verbatim (null means the user dismissed it, so
  // nothing reappears). This also clears a popup left from the tab's
  // previous session on an in-place /resume.
  st.suggestions = record.suggestions ?? null;
  st.confirm = null;
  st.abort = null;
  st.compacting = false;
  // An unnamed session with history: name it now, from its last exchanges.
  if (st.titleState === "heuristic") refineSessionTitle(st);
  invokePluginHook("sessionStart", { state: st, sessionId: st.session.id, resumed: true });
}

/**
 * After the first exchange of an auto-named session, ask the model for a
 * short title in the background. The heuristic name (cut from the first
 * prompt) is already in place, so a failure here is silent — and a manual
 * rename or session switch while the call is in flight wins.
 */
export function refineSessionTitle(st: AppState = state): void {
  // Restoring a session must not spend a completion request before the first
  // user-driven turn. The turn marks this flag before its first request.
  if (!hasUserPrompted) return;
  // Auto-titling keeps running while the session is unnamed by the user: the
  // title is regenerated from the most recent exchanges at every turn end,
  // so the tab tracks what the session is about right now. /session name
  // (manual) stops it for good.
  if (st.titleState === "manual" || st.titleState === "default") return;
  if (st.titlePending) return;
  const exchanges = st.messages.reduce((n, m) => n + (m.role === "user" ? 1 : 0), 0);
  if (exchanges === 0 || exchanges === st.titleAtExchanges) return;
  st.titlePending = true;

  const sessionId = st.session.id;
  const expectedName = st.session.name;
  // The titler rides on top of the complete live prompt instead of opening a
  // conversation of its own. Tools render into a DeepSeek system-prompt head,
  // so a separate titler prompt (own system text, empty tools) changed the
  // head and dropped the engine's conversation state - the next turn then
  // re-read the whole prompt. Same frozen head, same messages, same tools,
  // and the title instruction appended as the last user turn: the engine
  // continues the conversation and reads only that small tail.
  const live = st.messages.slice();
  const tools = allToolDefinitions(st.mode, st.cucodeMode);
  const surface = surfaceFor(st.cucodeMode);
  const chatMode = surface?.chatMode ?? false;
  const titleInstruction = surface?.titleInstruction?.(st) ??
    "You title coding-agent sessions. The conversation above is this session. " +
    "Reply with ONLY a short title: 2-6 words, lowercase, no quotes, no trailing punctuation.";
  void (async () => {
    try {
      const result = await streamChat({
        config,
        messages: [
          ...live,
          {
            role: "user",
            content: titleInstruction,
          },
        ],
        tools,
        chatMode,
      });
      const raw = stripControls(result.content || result.reasoning || "").trim();
      const title = raw
        .split(/\r?\n/)[0]
        .replace(/^["'`\s]+|["'`\s.]+$/g, "")
        .slice(0, 60)
        .trim();
      if (!title) return;
      // A session switch or a manual /session name while we were asking wins.
      if (st.session.id !== sessionId || st.session.name !== expectedName) return;
      st.session.name = title;
      st.titleState = "model";
      st.titleAtExchanges = exchanges;
      if (st === state) setMemorySource(title);
      saveCurrentSession(st);
      logAction("session_autotitle", { source: "model", title });
      debugCall(config, "session", "autotitle", { source: "model", title });
      drawNow();
    } catch {
      // Keep the previous title; the next turn-end retries.
    } finally {
      st.titlePending = false;
    }
  })();
}

/**
 * Tab management. `state` is always the active tab's AppState; switching
 * swaps the reference so every existing code path keeps working unchanged.
 * Async turn code captures its own `st` and is unaffected by switches.
 */
export function tabIsEmpty(st: AppState): boolean {
  return (
    st.entries.length === 0 &&
    st.messages.length <= 1 &&
    !st.streaming &&
    !st.compacting &&
    st.queue.length === 0 &&
    st.pendingShell.length === 0
  );
}

/** Short header-tab label for a session: its title, or "new" before naming. */
export function sessionTabLabel(st: AppState): string {
  return isDefaultSessionName(st.session.name) ? "new" : st.session.name;
}

/** Build the complete tab list before the extended-view split. */
function headerTabList(): TabInfo[] {
  // Count running background jobs per owning tab so the session tab itself
  // advertises them (spinner + ·$N): open that tab to monitor the work.
  // A finished job no longer counts here; its subtask tab lingers only if the
  // user opened it, otherwise it retires when the result is delivered.
  const jobCounts = new Map<AppState, number>();
  for (const { job, owner } of shellJobs.values()) {
    if (job.done) continue;
    jobCounts.set(owner, (jobCounts.get(owner) ?? 0) + 1);
  }
  const list: TabInfo[] = tabs.map((t, i) => ({
    kind: "session" as const,
    label: sessionTabLabel(t),
    index: i,
    // A session showing a shell pane or a full-size view is not itself the
    // active tab: the corresponding second-bar tab carries the highlight.
    active:
      i === activeTab &&
      t.jobView === null &&
      (!config.extendedSessionView || t.sessionView === "chat"),
    streaming: t.streaming || t.compacting,
    waiting: !!t.confirm,
    jobs: jobCounts.get(t) ?? 0,
  }));
  for (const { job, owner } of shellJobs.values()) {
    const ownerIndex = tabs.indexOf(owner);
    if (ownerIndex < 0) continue;
    list.push({
      kind: "shell" as const,
      // The task, not the boilerplate: the agent wraps every command in
      // `cd <dir> && ...`, which would label all these tabs "cd /c/...".
      label: shellJobLabel(job.command),
      jobId: job.id,
      owner: ownerIndex,
      // The subtask tab lights up while its owning session is showing that
      // job's output pane.
      active:
        ownerIndex === activeTab &&
        owner.jobView === job.id &&
        owner.jobViewKind === "shell" &&
        (!config.extendedSessionView || owner.sessionView === "chat"),
      // Spinner while the process runs; a finished one sits still until the
      // user closes its tab.
      streaming: !job.done,
    });
  }
  for (const { worker, owner } of workerJobs.values()) {
    const ownerIndex = tabs.indexOf(owner);
    if (ownerIndex < 0) continue;
    list.push({
      kind: "worker" as const,
      // The brief's opening words: the whole task would crowd the strip.
      label: subagentLabel(worker.task),
      workerId: worker.id,
      owner: ownerIndex,
      active:
        ownerIndex === activeTab &&
        owner.jobView === worker.id &&
        owner.jobViewKind === "worker" &&
        (!config.extendedSessionView || owner.sessionView === "chat"),
      streaming: !worker.done,
    });
  }
  return list;
}

/**
 * The top header strip. Extended mode keeps shell subtasks off this line;
 * legacy mode retains the original session-then-shell ordering.
 */
export function headerTabs(): TabInfo[] {
  const list = headerTabList();
  return config.extendedSessionView
    ? list.filter((tab) => tab.kind === "session")
    : list;
}

/**
 * The second bar belongs to the active session only: Chat, Stats and Sys always
 * are present, followed by that session's spawned shell tabs.
 */
export function sessionViewTabs(): TabInfo[] {
  if (!config.extendedSessionView) return [];
  const active = tabs[activeTab];
  const list: TabInfo[] = [
    {
      kind: "view",
      view: "chat",
      label: "Chat",
      active: active.sessionView === "chat" && active.jobView === null,
      streaming: false,
    },
    {
      kind: "view",
      view: "sys",
      label: "Sys",
      active: active.sessionView === "sys",
      streaming: false,
    },
  ];
  for (const view of pluginSessionViews()) {
    const tab: TabInfo = {
      kind: "view",
      view: view.id,
      label: view.label,
      active: active.sessionView === view.id,
      streaming: false,
    };
    const before = view.before ? list.findIndex((candidate) => candidate.view === view.before) : -1;
    if (before >= 0) list.splice(before, 0, tab);
    else list.push(tab);
  }
  list.push(
    ...headerTabList().filter(
      (tab) => (tab.kind === "shell" || tab.kind === "worker") && tab.owner === activeTab,
    ),
  );
  return list;
}

export function activateTab(i: number): void {
  activeTab = Math.min(i, tabs.length - 1);
  const next = tabs[activeTab];
  const returnToChat = next.sessionView !== "chat" || next.jobView !== null;
  state = next;
  // Landing on a session tab means the conversation, not a shell pane or a
  // full-size Stats/Sys view. Each tab keeps its own conversation and samples.
  state.jobView = null;
  state.jobViewKind = "shell";
  state.statsPopup = false;
  state.sessionView = "chat";
  if (returnToChat) state.scrollOffset = 0;
  sessionTabScroll = 0;
  // Keep the active tab inside the (possibly scrolled) header window.
  const win = tabWindow(headerTabs(), cols(), tabScroll);
  if (activeTab < win.first || activeTab > win.last) tabScroll = activeTab;
  setSelection(null);
  setPendingClick(null);
  setMemorySource(state.session.name);
  syncMemoryStore(state);
  applySystemPrompt();
}

/** Save the current tab and switch to an existing one. */
export function switchTab(i: number): void {
  if (i < 0 || i >= tabs.length || i === activeTab) return;
  saveCurrentSession();
  activateTab(i);
  saveTabLayout();
  drawNow();
}

/** Push a fresh AppState as a new tab and make it active. */
export function openTab(st: AppState): void {
  saveCurrentSession();
  tabs.push(st);
  activateTab(tabs.length - 1);
  saveTabLayout();
}

/** Close tab i: save it, abort any in-flight turn, kill its shell jobs. */
export function closeTab(i: number): void {
  if (i < 0 || i >= tabs.length) return;
  const st = tabs[i];
  for (const [id, entry] of shellJobs) if (entry.owner === st) killShellJob(id);
  for (const [id, entry] of workerJobs) if (entry.owner === st) killWorkerJob(id);
  st.abort?.abort();
  saveCurrentSession(st);
  tabs.splice(i, 1);
  if (tabs.length === 0) tabs.push(createState());
  activateTab(Math.min(i, activeTab));
  saveTabLayout();
  drawNow();
}

/** `/new`: a fresh session in a NEW tab; the other tabs stay open. */
export function startNewSession(name?: string): void {
  const st = createState(name);
  st.cucodeMode = state.cucodeMode;
  const surface = surfaceFor(state.cucodeMode);
  st.persona = surface?.carryPersona ? state.persona : null;
  // The new tab's persona decides its store; sync before building its head so
  // the memory block reads the right database, not the previous tab's.
  syncMemoryStore(st);
  st.messages = [systemMessage(systemPromptText(st))];
  st.tokensUsed = estimateContextTokens(st.messages);
  clearSessionEntries(st.session.id);
  openTab(st);
  saveCurrentSession(st);
  logAction("session_start", { id: st.session.id, name: st.session.name });
  invokePluginHook("sessionStart", { state: st, sessionId: st.session.id, resumed: false });
  info(`New session ${st.session.name} (${st.session.id}) in a new tab.`);
  drawNow();
}

/**
 * Snapshot this folder's open tabs so the next cucode started in the same
 * directory rebuilds the same strip. Untouched empty tabs are skipped: they
 * carry nothing worth restoring, and saving the always-present fresh tab
 * would resurrect a pointless empty session on every launch.
 */
export function saveTabLayout(): void {
  const ids: string[] = [];
  let active = 0;
  for (let i = 0; i < tabs.length; i += 1) {
    if (tabIsEmpty(tabs[i])) continue;
    if (i === activeTab) active = ids.length;
    ids.push(tabs[i].session.id);
  }
  writeTabLayout(process.cwd(), state.cucodeMode, ids, active);
}

/**
 * True when at least one open tab carries a conversation worth recording.
 * An untouched startup placeholder (or a strip whose tabs were all left empty)
 * has nothing to save, and writing it as an empty layout would delete this
 * folder's saved strip instead of preserving it.
 */
export function stripHasContent(): boolean {
  return tabs.some((st) => !tabIsEmpty(st));
}

/**
 * Rebuild one surface's tab strip for this folder from its saved layout.
 * Sessions deleted since are skipped; when nothing survives, the fresh single
 * tab stays. An explicit --resume overrides the restore (see start()). When
 * showStartScreen is true, the restored active tab is covered by the chooser.
 */
export function restoreTabLayout(mode: CucodeMode = state.cucodeMode, showStartScreen = false): void {
  const layout = readTabLayout(process.cwd(), mode);
  if (!layout || layout.tabs.length === 0) return;
  let opened = 0;
  for (const id of layout.tabs) {
    // Read exactly the ids the layout names; the full-directory scan
    // readAllSessions does is wasted work here, and sessions deleted since
    // simply read as null.
    const record = readSessionById(id);
    if (!record) continue;
    if (opened === 0) {
      // The startup tab already exists: fill it instead of opening a twin.
      restoreSession(record, tabs[0]);
    } else {
      const st = createState();
      restoreSession(record, st);
      tabs.push(st);
    }
    opened += 1;
  }
  if (opened === 0) return;
  tabScroll = 0;
  activateTab(Math.min(Math.max(0, layout.active), opened - 1));
  if (showStartScreen) {
    state.startScreen = true;
    state.startScreenResume = true;
  }
}

/** Save every tab of the running instance, abort its turns and kill its jobs. */
function retireInstanceStrip(): void {
  for (let i = tabs.length - 1; i >= 0; i -= 1) {
    const st = tabs[i];
    for (const [id, entry] of shellJobs) if (entry.owner === st) killShellJob(id);
    for (const [id, entry] of workerJobs) if (entry.owner === st) killWorkerJob(id);
    st.abort?.abort();
    saveCurrentSession(st);
  }
  tabs.length = 0;
  tabScroll = 0;
}

/**
 * Move the whole instance to the other surface.
 *
 * Code and chat are two kinds of session, not two settings on one conversation,
 * so crossing over never carries a tab's history with it: the running strip is
 * saved under its own mode and torn down, and the other mode's strip is loaded
 * in its place, or one fresh tab when this folder has never run that surface. A
 * persona can therefore never be looking at a coding transcript, and a coding
 * session never wakes up wearing someone else's prompt.
 */
export function switchInstanceMode(mode: CucodeMode): void {
  // Only a strip that actually holds a conversation is worth saving. A fresh
  // startup placeholder carries nothing, so saving it would wipe the layout the
  // folder left behind for the surface being crossed out of.
  const nextMode = normalizeCucodeMode(mode);
  if (state.cucodeMode !== nextMode && stripHasContent()) saveTabLayout();
  retireInstanceStrip();
  const fresh = createState(undefined, false);
  fresh.cucodeMode = nextMode;
  fresh.persona = null;
  tabs.push(fresh);
  activeTab = 0;
  state = fresh;
  // The other surface's saved strip takes over if this folder has one; the
  // restored records carry their own mode, which is by construction the one
  // this instance just became.
  restoreTabLayout(nextMode, false);
  if (state.cucodeMode !== nextMode) state.cucodeMode = nextMode;
  syncMemoryStore(state);
  applySystemPrompt(state, true);
  saveCurrentSession(state);
  logAction("instance_mode_switch", { mode: nextMode, tabs: tabs.length });
  invokePluginHook("modeSwitch", { state, mode: nextMode });
  drawNow();
}

/** Format a session timestamp for the picker rows ("2026-12-13 23:57"). */
export function formatSessionTime(iso: string): string {
  return iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso || "unknown";
}
