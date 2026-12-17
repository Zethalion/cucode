#!/usr/bin/env bun
import { createInterface } from "node:readline";
import { appendFileSync, readFileSync, statSync, watchFile } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import {
  appVersion,
  buildInfo,
  fetchLatestRelease,
  GITHUB_URL,
  isNewer,
} from "./about";
import { detectContextSize, detectProviderModel, listProviderModels } from "./provider";
import {
  IMAGE_THUMB_H,
  IMAGE_THUMB_W,
  imageCropFor,
  imageKnown,
  isImagePath,
  loadImage,
  loadVisionImage,
  parseImageCrop,
  parseVisionSide,
  peekImage,
  VISION_DETAIL_SIDE,
} from "./image";
import type { ImageCrop, PixelData } from "./image";
import { decodeKey } from "./image";
import {
  KITTY_DELETE_VIEWPORT,
  KITTY_QUERY,
  CELL_SIZE_QUERY,
  DA1_QUERY,
  collectSixelMarkers,
  createProbeResult,
  couldBeReplyPrefix,
  decideMode,
  expandKittyMarkers,
  feedProbeReplies,
  graphicsCleanup,
  imageMode,
  kittyRecord,
  kittyTransmitFrames,
  placementFor,
  previewScale,
  setCellPixels,
  setImageMode,
  sixelData,
  sixelRecord,
} from "./graphics";
import type { ImageMode, ProbeResult } from "./graphics";
import { Worker } from "node:worker_threads";

import { CONFIG_FILE, DEFAULT_MAX_STEPS, DEFAULT_MAX_TOOL_CALLS, DEFAULT_MODEL, SKILL_STATES, compactTriggerTokensFor, loadConfig, saveConfig, type Config, type DiffMode, type SkillState } from "./config";
import { applyProfile, listProfiles, profileById, profileForModel } from "./modelProfiles";
import { TOOL_DEFINITIONS, readFileForPrompt, runTool } from "./tools";
import {
  callMcpTool,
  closeMcpConnection,
  connectMcpServer,
  isMcpToolName,
  mcpEndpoint,
  mcpToolDefinitions,
  type McpConnection,
  type McpServerConfig,
} from "./mcp";
import { splitDiffBlock } from "./diff";
import { TOOL_SLOTS } from "./taskpool";
import { discoverSkills, renderSkillIndexBlock, skillRoots } from "./skills";
import {
  estimateContextTokens,
  estimateTokens,
  fitMessagesToWindow,
  parseContextOverflow,
  sanitizeWireToolCalls,
  streamChat,
  type ChatMessage,
  type ProviderTimings,
} from "./api";
import { sessionAverage } from "./speedworker";
import { isDangerousCommand, findListeningPid, KILL_VERB_RE, isTreeKillCommand, ancestorChain, refreshProcessTable, type ProtectedTargets, type ShellJob } from "./shell";
import { liveInstancePids, registerInstancePid, setInstanceLineage, spawnedPids, unregisterInstancePid } from "./instances";
import { redactSecrets } from "./redact";
import { collectWorkspaceFiles, matchWorkspaceFiles } from "./filematches";
import {
  appendSessionEntry,
  appendSessionLog,
  clearSessionEntries,
  createSession,
  findSessions,
  heuristicTitle,
  isDefaultSessionName,
  readAllSessions,
  readSessionEntries,
  readTabLayout,
  saveSession,
  seedSessionEntries,
  sessionFilePath,
  sessionLogLines,
  sessionLogPath,
  titleExcerpt,
  writeTabLayout,
  type TitleState,
  type SessionMeta,
  type SessionRecord,
} from "./session";
import { startWebServer } from "./web";
import { DEBUG_CHANNEL_HINTS, SLASH_COMMANDS, USAGE } from "./helptext";
import { completeSlashCommand, handlePromptKey, handlePromptMouse, navigateHistory, nextWordEnd, previousWordStart } from "./composer";
import { handleMouse, handleShellPickKey, selection, shellPick, setPendingClick, setRmbAnchor, setSelecting, setSelection } from "./input";
import { handleSlash } from "./commands";
import { adjustPopupView, exitJobView, killShellJob, openImageExternally, runningShellJobCount, sendPopupViewToModel, shellJobs, submitPrompt } from "./turn";
import { acceptFilePopup, acceptSessionPopup, acceptSuggestion, acceptUndoPopup, closeSessionPopup, closeUndoPopup, forkUndoPopup, formatConversationForSummary, moveFilePopup, moveSessionPopup, moveUndoPopup, openUndoPopup, parseSuggestions, performUndo, refreshFilePopup, resumeSession, setFileIndex } from "./pickers";
import { addEntry, bumpTranscript, clearStatusNote, clickRegions, cols, drawInputOnly, drawNow, escHintShown, finishGraphicsProbe, graphicsProbe, maxScrollOffset, popKittyKeyboard, popupBudget, requestRender, rows, screenLines, scrollUp, scrollbarInfo, setEscHintShown, setStatusNote, startGraphicsProbe } from "./render";
import { allToolDefinitions, applyPromptEditor, bumpMenuField, closeMcpOne, closeMemoryManager, connectMcpAll, connectMcpOne, cycleMenuField, editorLines, editorOffsetAt, handleMemoryKey, handleMenuKey, mcpConns, mcpStatusLine, openMemoryManager, openMenu, openPromptEditor, promptSelection, runMemoryAction } from "./menu";
import { armSpeedTargets, clearSpeedTargetIfOwned, foldRequestSpeed, postSpeedSample, startContextDetection, startSpeedWorker, startUpdateCheck, stopSpeedWorker, takeSpeedWorker, updateCheck, updateText } from "./telemetry";
import { undoHistory, type UndoTarget } from "./undo";
import {
  ACTION_LOG_FILE,
  DEBUG_CHANNELS,
  DEBUG_FILE,
  actionCall,
  actionLines,
  clearActionLog,
  clearDebugLog,
  debugCall,
  debugLines,
  type DebugChannel,
} from "./debug";
import {
  MEMORY_DB_PATH,
  MEMORY_KINDS,
  MEMORY_MD_PATH,
  addMemory,
  countMemories,
  deleteMemory,
  getMemory,
  listMemories,
  type MemoryRow,
  memoryEvents,
  memoryPaths,
  memoryStats,
  noteMemory,
  parseMemoryArgs,
  renderMemoryBlock,
  searchMemories,
  setMemorySource,
  setPinned,
  syncMemoryMd,
  updateMemory,
} from "./memory";
import {
  applySelection,
  extractSelectedText,
  formatToolCall,
  filePopupHeight,
  fitTranscript,
  renderInputBox,
  renderScreen,
  shellJobLabel,
  tabWindow,
  TabInfo,
  renderTranscriptDetailed,
  rowUpdate,
  suggestionPopupHeight,
  promptEditorLayout,
  wrapPromptLines,
  type ClickRegion,
  type Entry,
  type FilePopupState,
  type MenuField,
  type MenuState,
  type MemoryManagerState,
  type PromptEditorState,
  type PromptLine,
  type ScrollbarInfo,
  type ScreenSelection,
  type SessionPopupState,
  type UndoPopupState,
  type SuggestionItem,
  type SuggestionPopupState,
  type TranscriptRender,
} from "./ui";
import { decodeKeys, type Key } from "./keys";
import {
  displayWidth,
  nextCluster,
  prevCluster,
  setAmbiguousWide,
  snapToCluster,
  stripControls,
  trimReasoningForContext,
} from "./text";

// CUCODE_TRACE_STDOUT tees every stdout write (timestamped, JSON-escaped) to
// a log file so a stray bell on a real terminal can be pinned to the exact
// write that emitted it. "1" logs to ~/.cucode/stdout-trace.log; any other
// value is taken as the file path.
const TRACE_STDOUT = process.env.CUCODE_TRACE_STDOUT;
if (TRACE_STDOUT) {
  const tracePath =
    TRACE_STDOUT === "1" ? join(dirname(CONFIG_FILE), "stdout-trace.log") : TRACE_STDOUT;
  const realWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]): boolean => {
    try {
      appendFileSync(tracePath, `${new Date().toISOString()} ${JSON.stringify(String(chunk))}\n`);
    } catch {
      // a broken trace must never break output
    }
    return (realWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
}


interface ConfirmState {
  prompt: string;
  resolve: (approved: boolean) => void;
  /** Bare Enter counts as approval (n/Y prompts); default is y/N. */
  enterYes?: boolean;
}

// Session auto-naming state (TitleState, from session.ts): "default" = still
// the generated timestamp name, "heuristic" = titled from the first prompt (a
// model call may refine it), "model" = titled by the model, "manual" = user
// renamed it (auto stops).

export interface AppState {
  /** Unique id; keys the transcript render cache so tabs never collide. */
  uid: number;
  entries: Entry[];
  messages: ChatMessage[];
  tokensUsed: number;
  /**
   * The exact prompt-token count the provider last reported, together with
   * the message count of the request it measured. The character estimate
   * under-counts dense code and ignores tool schemas and chat-template
   * overhead, so the compaction gate trusts the engine's number and only
   * estimates what was appended after it. Cleared whenever history shrinks.
   */
  enginePrompt?: { tokens: number; messages: number };
  speed: number | null;
  /** Recent-window throughput from the speed worker (live mode display). */
  speedLive: number | null;
  /**
   * Session-wide throughput: every token this session generated over the
   * total time the model spent generating. This is the figure the status
   * bar shows in "avg" mode.
   */
  speedSession: number | null;
  /** Session-average numerator: generated tokens of all finished requests. */
  genTokensTotal: number;
  /** Session-average denominator: generation time of all finished requests, ms. */
  inferMsTotal: number;
  /** The request in flight has already been folded into the session totals. */
  speedCommitted: boolean;
  /** The last request's rate came from the provider's own timings, which
   *  beat our measurement: the worker's closing update must not replace it. */
  speedFromEngine: boolean;
  /**
   * Prefill (prompt processing) speed of the last request: the provider's
   * own timings when it reports them, else prompt_tokens / time-to-first-token.
   */
  prefillSpeed: number | null;
  /** streamChat call counter within a turn; keys the speed tracker's reset. */
  stepIndex: number;
  /** performance.now() right before the current streamChat call (TTFT base). */
  requestStartAt: number | null;
  streaming: boolean;
  scrollOffset: number;
  /** Insert/overwrite typing mode, toggled with the Insert key. */
  overwrite: boolean;
  queue: string[];
  input: string;
  cursor: number;
  history: string[];
  historyIndex: number;
  /**
   * In-flight slash-command completion cycle: the alphabetically sorted
   * matches from the first Tab and the index currently shown. Consecutive
   * Tabs walk this list and wrap; any edit to the input abandons it.
   */
  slashCycle: { matches: string[]; index: number } | null;
  session: SessionMeta;
  menu: MenuState | null;
  confirm: ConfirmState | null;
  /**
   * Set to the served model id after the user declined the "served model
   * changed" gate at a turn start. Queued prompts stay held until a real
   * prompt acknowledges (or resolves) the swap.
   */
  modelPause: string | null;
  filePopup: FilePopupState | null;
  suggestions: SuggestionPopupState | null;
  /** Expanded image preview shown over the chat; any click or Esc closes it. */
  imagePopup: { path: string; crop: ImageCrop | null; zoom: number; cx: number; cy: number } | null;
  /** Resume-session picker; centered over the chat like the config menu. */
  sessionPopup: SessionPopupState | null;
  /** /undo history picker: pick a prompt turn to roll back to or fork at. */
  undoPopup: UndoPopupState | null;
  abort: AbortController | null;
  firstTokenAt: number | null;
  outputTokens: number;
  /** Memory manager popup (per-tab); null when closed. */
  memoryPopup: MemoryManagerState | null;
  /** System-prompt edit window, opened from the config menu. */
  promptEdit: PromptEditorState | null;
  /**
   * Context estimate of the messages sent with the current request, taken
   * right before each streamChat call. While streaming the status bar shows
   * promptTokens + outputTokens, so the ctx readout grows with the answer
   * instead of freezing until the turn's usage arrives.
   */
  promptTokens: number;
  /** Bumped whenever `entries` mutates; keys the memoized transcript render. */
  entriesRev: number;
  /** Count of logged entries evicted from the in-memory window (paging floor). */
  pagedBase: number;
  /** A manual /compact is rewriting this tab's messages. */
  compacting: boolean;
  /** First ESC of a double-ESC interrupt pressed in this tab. */
  escPending: boolean;
  /** Background shell results that landed mid-turn; injected at the next
   *  step boundary. Kept out of the user queue so Shift+Up, the queue count,
   *  and the queue strip only ever deal with the user's own messages. */
  pendingShell: string[];
  /**
   * Shell subtask whose output this tab is showing instead of the
   * conversation (clicking the subtask's tab opens it, Esc or clicking a
   * session tab closes it).
   */
  jobView: number | null;
  /** Protects unlogged entries of the in-flight step from eviction. */
  evictFloor: number;
  /** Session auto-naming state: "default" = generated name, "manual" = renamed. */
  titleState: TitleState;
  /** A model auto-title request is in flight for this tab. */
  titlePending: boolean;
  /** User exchanges the current auto-title was generated from (retry guard). */
  titleAtExchanges: number;
  /**
   * Memory ids the frozen prompt block was armed with at this tab's first
   * render. The block re-renders (compaction, config save) only ever from
   * these ids, so memories created after the tab started never enter it —
   * they land at the end of the chat instead (see sessionMemoryIds).
   */
  memoryBlockIds: number[] | null;
  /** Memory ids created during this tab's lifetime, kept out of the block. */
  sessionMemoryIds: number[];
}

export let config: Config = loadConfig();
// Seam for moved-out code: reassignment of main's live config binding goes
// through this setter (ESM imports are read-only across modules).
export function setConfig(next: Config): void { config = next; }

// Live two-way config sync: cucode web (or a hand edit) writing the same
// file is adopted here within two seconds, no restart. Comparing serialized
// values makes the watch a no-op for our own saves, so the transcript only
// mentions reloads that actually changed something.
let lastConfigStamp = 0;
function applyExternalConfigReload(): void {
  if (state.streaming) {
    // The prompt snapshot mid-turn is what the provider is answering;
    // defer the reload to the watch tick after the turn settles.
    return;
  }
  const fresh = loadConfig();
  if (JSON.stringify(fresh) === JSON.stringify(config)) return;
  config = fresh;
  setAmbiguousWide(config.ambiguousWide);
  applyMouseCapture();
  for (const tab of tabs) {
    applySystemPrompt(tab, true);
    tab.enginePrompt = undefined;
    tab.tokensUsed = estimateContextTokens(tab.messages);
    saveCurrentSession(tab);
  }
  setFileIndex(null);
  logAction("config_reload", { configFile: CONFIG_FILE, source: "disk-watch" });
  info("Config changed on disk (cucode web edit?): reloaded live, all tabs included.");
  requestRender();
}
function startConfigFileWatch(): void {
  try {
    lastConfigStamp = statSync(CONFIG_FILE).mtimeMs;
  } catch {
    lastConfigStamp = 0;
  }
  watchFile(CONFIG_FILE, { interval: 2000 }, (curr) => {
    if (curr.mtimeMs === lastConfigStamp) return;
    lastConfigStamp = curr.mtimeMs;
    applyExternalConfigReload();
  });
}

// The text-measurement module counts ambiguous-width characters per this
// setting; re-applied whenever the config is saved or reloaded.
setAmbiguousWide(config.ambiguousWide);

// Mouse reporting (clicks, wheel, box toggles) is mutually exclusive with the
// terminal's native drag-select + right-click copy; the config toggle flips
// the DEC modes live so the user can copy text without restarting.
export function applyMouseCapture(): void {
  process.stdout.write(
    config.mouseCapture
      ? "\x1b[?1000h\x1b[?1002h\x1b[?1006h"
      : "\x1b[?1006l\x1b[?1002l\x1b[?1000l",
  );
}




let nextTabUid = 1;

/** A fresh conversation state; each browser-style tab owns exactly one. */
export function createState(name?: string): AppState {
  const st: AppState = {
    uid: nextTabUid++,
    entries: [],
    messages: [{ role: "system", content: config.systemPrompt }],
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
    slashCycle: null,
    session: createSession(name),
    menu: null,
    confirm: null,
    modelPause: null,
    filePopup: null,
    suggestions: null,
    imagePopup: null,
    sessionPopup: null,
    undoPopup: null,
    abort: null,
    firstTokenAt: null,
    outputTokens: 0,
    promptTokens: 0,
    memoryPopup: null,
    promptEdit: null,
    entriesRev: 0,
    pagedBase: 0,
    compacting: false,
    escPending: false,
    pendingShell: [],
    jobView: null,
    evictFloor: 0,
    titleState: name?.trim() ? "manual" : "default",
    titlePending: false,
    titleAtExchanges: 0,
    memoryBlockIds: null,
    sessionMemoryIds: [],
  };
  st.tokensUsed = estimateContextTokens(st.messages);
  return st;
}

// Open tabs: each holds a full AppState. `state` always points at the active
// one; async turn code captures its own tab (`st`) so background tabs keep
// receiving their streams after a switch.
export const tabs: AppState[] = [createState()];
export let activeTab = 0;
// First visible tab when the header strip overflows the terminal width;
// the ◀/▶ arrows move it. Pure view state, shared by all tabs.
export let tabScroll = 0;
// Seam for input.ts: the header wheel lives over there, the scroll offset
// belongs to the tab strip here.
export function setTabScroll(next: number): void { tabScroll = next; }
// Blink phase of the emulated overwrite cursor (the real terminal cursor
// is hidden in that mode, so the ▒ block blinks on a timer instead).
export let cursorBlinkOn = true;
export let state: AppState = tabs[activeTab];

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
 * like /system, /reload or a config save asks for it).
 *
 * The block is a session-start snapshot: the first render arms the tab with
 * the ids present in the store, and every later re-render draws only from
 * those ids. Memories created while the tab lives never enter the block —
 * they land at the end of the chat instead (memorySavedThisSession).
 */
export function systemPromptText(st: AppState): string {
  let text = config.systemPrompt;
  if (config.memoryEnabled) {
    if (!st.memoryBlockIds) st.memoryBlockIds = listMemories().map((row) => row.id);
    const armed = new Set(st.memoryBlockIds);
    const block = renderMemoryBlock(config.memoryMaxChars, listMemories().filter((row) => armed.has(row.id)));
    if (block) text = `${text}\n\n${block}`;
  }
  // Skills ride as a compact name+description index only (three sections:
  // available, dormant, disabled); bodies stay on disk until the skill tool
  // loads one. The scan reads just each file's frontmatter head.
  const skillsBlock = renderSkillIndexBlock(config, process.cwd());
  if (skillsBlock) text = `${text}\n\n${skillsBlock}`;
  const activeProfile = profileById(config.modelProfileId);
  if (activeProfile) text = `${text}\n\n${activeProfile.addendum}`;
  return text;
}

/** One-line chat notice for a memory saved during the session. */
function memoryChatNote(row: MemoryRow): string {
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
export function applySystemPrompt(st: AppState = state, force = false): void {
  if (!force && st.messages.some((message) => message.role === "user")) return;
  st.messages[0] = { role: "system", content: systemPromptText(st) };
  st.tokensUsed = estimateContextTokens(st.messages);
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
  saveCurrentSession();
  logAction("memory_change", { change: summary, detail });
  debugCall(config, "memory", "change", { change: summary, detail });
}

export function saveCurrentSession(st: AppState = state): void {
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
    suggestions: st.suggestions,
  };

  st.session.updatedAt = updatedAt;
  saveSession(record);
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

  st.messages = record.messages.length
    ? record.messages
    : [{ role: "system", content: config.systemPrompt }];
  // The saved system message is a snapshot; memory may have moved on since it was written.
  st.messages[0] = { role: "system", content: systemPromptText(st) };
  if (st === state) setMemorySource(record.name);
  st.entries = record.entries;
  st.pagedBase = record.pagedBase ?? 0;
  if (st.pagedBase === 0 && record.entries.length) {
    // Pre-windowing session: the record holds the full history, so seed the
    // append-only log from it; eviction can then page everything back.
    seedSessionEntries(record.id, record.entries);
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
  st.historyIndex = st.history.length;
  st.filePopup = null;
  st.sessionPopup = null;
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
}

/**
 * After the first exchange of an auto-named session, ask the model for a
 * short title in the background. The heuristic name (cut from the first
 * prompt) is already in place, so a failure here is silent — and a manual
 * rename or session switch while the call is in flight wins.
 */
export function refineSessionTitle(st: AppState = state): void {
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
  const excerpt = titleExcerpt(st.messages, 20);
  void (async () => {
    try {
      const result = await streamChat({
        config,
        messages: [
          {
            role: "system",
            content:
              "You title coding-agent sessions. Reply with ONLY a short title: " +
              "2-6 words, lowercase, no quotes, no trailing punctuation.",
          },
          {
            role: "user",
            content:
              `Recent conversation (oldest first, newest last):\n${excerpt}`,
          },
        ],
        tools: [],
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
function sessionTabLabel(st: AppState): string {
  return isDefaultSessionName(st.session.name) ? "new" : st.session.name;
}

/** The header strip: every open session tab, then the shell subtasks. */
export function headerTabs(): TabInfo[] {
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
    // A session showing one of its shell panes is not itself the active tab:
    // the subtask tab carries the highlight instead.
    active: i === activeTab && t.jobView === null,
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
      active: ownerIndex === activeTab && owner.jobView === job.id,
      // Spinner while the process runs; a finished one sits still until the
      // user closes its tab.
      streaming: !job.done,
    });
  }
  return list;
}

function activateTab(i: number): void {
  activeTab = Math.min(i, tabs.length - 1);
  state = tabs[activeTab];
  // Landing on a session tab means the conversation, not a shell pane.
  state.jobView = null;
  // Keep the active tab inside the (possibly scrolled) header window.
  const win = tabWindow(headerTabs(), cols(), tabScroll);
  if (activeTab < win.first || activeTab > win.last) tabScroll = activeTab;
  setSelection(null);
  setPendingClick(null);
  setMemorySource(state.session.name);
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
  st.messages = [{ role: "system", content: systemPromptText(st) }];
  st.tokensUsed = estimateContextTokens(st.messages);
  clearSessionEntries(st.session.id);
  openTab(st);
  saveCurrentSession(st);
  logAction("session_start", { id: st.session.id, name: st.session.name });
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
  writeTabLayout(process.cwd(), ids, active);
}

/**
 * Rebuild this folder's tab strip from the saved layout at startup. Sessions
 * deleted since are skipped; when nothing survives, the fresh single tab
 * stays. An explicit --resume overrides the restore (see start()).
 */
function restoreTabLayout(): void {
  const layout = readTabLayout(process.cwd());
  if (!layout || layout.tabs.length === 0) return;
  const byId = new Map(readAllSessions().map((record) => [record.id, record]));
  let opened = 0;
  for (const id of layout.tabs) {
    const record = byId.get(id);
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
}

/** Format a session timestamp for the picker rows ("2026-12-13 23:57"). */
export function formatSessionTime(iso: string): string {
  return iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso || "unknown";
}


function selectKeepStart(messages: ChatMessage[], keepTokens: number): number {
  if (messages.length <= 1) return 1;

  // Pick the latest user turn whose tail is at least `keepTokens` long.
  // That keeps the recent working context while summarizing older turns.
  for (let i = messages.length - 1; i >= 1; i -= 1) {
    if (messages[i].role !== "user") continue;
    if (estimateContextTokens(messages.slice(i)) >= keepTokens) return i;
  }

  return 1;
}

function dropOldestMessages(messages: ChatMessage[], budget: number): ChatMessage[] {
  if (messages.length <= 1) return messages;

  const system = messages[0];
  let start = 1;
  let total = estimateContextTokens(messages);

  while (total > budget && start < messages.length) {
    let nextUser = start + 1;
    while (nextUser < messages.length && messages[nextUser].role !== "user") nextUser += 1;
    if (nextUser >= messages.length) break;

    const block = messages.slice(start, nextUser);
    total -= estimateContextTokens(block);
    start = nextUser;
  }

  return [system, ...messages.slice(start)];
}

export async function compactMessages(
  messages: ChatMessage[],
  config: Config,
): Promise<{ messages: ChatMessage[]; summary: string }> {
  if (messages.length <= 1) return { messages, summary: "" };

  const keepTokens = Math.max(1, config.compactKeepTokens);
  const start = selectKeepStart(messages, keepTokens);

  if (start <= 1) {
    debugCall(config, "compaction", "skip", { keepTokens, start });
    return { messages, summary: "" };
  }

  const older = messages.slice(1, start);
  if (older.length === 0) {
    debugCall(config, "compaction", "skip", { keepTokens, start });
    return { messages, summary: "" };
  }

  let summary = "";

  try {
    const transcript = formatConversationForSummary(older);
    debugCall(config, "compaction", "summary_request", {
      olderMessages: older.length,
      keepTokens,
      transcriptLength: transcript.length,
    });
    const result = await streamChat({
      config,
      messages: [
        {
          role: "system",
          content: "You are compacting a coding-assistant conversation.",
        },
        {
          role: "user",
          content:
            `${config.compactInstructions}\n\n` +
            `Conversation to compact:\n\n${transcript}\n\n` +
            "Write a concise summary. Keep the current direction and important facts.",
        },
      ],
      tools: [],
    });

    summary = (result.content || result.reasoning).trim();
    debugCall(config, "compaction", "summary", {
      olderMessages: older.length,
      summaryLength: summary.length,
    });
  } catch {
    summary = "";
  }

  if (!summary) {
    const triggerTokens = Math.max(1, compactionTriggerTokens(config));
    debugCall(config, "compaction", "fallback", { olderMessages: older.length });
    return { messages: dropOldestMessages(messages, triggerTokens), summary: "" };
  }

  const originalSystem = messages[0];

  return {
    messages: [
      originalSystem,
      {
        role: "system",
        content: `Earlier conversation summary:\n${summary}`,
      },
      ...messages.slice(start),
    ],
    summary,
  };
}

export function compactionTriggerTokens(cfg: Config): number {
  return compactTriggerTokensFor(cfg);
}

/**
 * The context size the compaction gate is checked against. The character
 * estimate alone systematically under-counts (dense code, tool schemas,
 * template markers): a session can sit "under trigger" on the estimate and
 * still be refused by the provider with context_length_exceeded. Once the
 * provider has reported the exact prompt size, trust it and add only the
 * estimate of the messages appended since that measurement.
 */
export function contextTokensGuard(st: AppState): number {
  const est = estimateContextTokens(st.messages);
  const seen = st.enginePrompt;
  if (!seen || st.messages.length < seen.messages) return est;
  return Math.max(est, seen.tokens + estimateContextTokens(st.messages.slice(seen.messages)));
}

export async function compactNow(): Promise<void> {
  const st = state;
  if (st.compacting) {
    info("Compaction is already in progress.");
    return;
  }
  if (st.streaming) {
    info("Wait for the current reply to finish before compacting.");
    return;
  }

  const before = estimateContextTokens(st.messages);
  st.compacting = true;
  logAction("compact_manual_start", { before });
  debugCall(config, "compaction", "manual_start", { before });
  info("Compacting conversation...");

  try {
    const compacted = await compactMessages(st.messages, config);
    st.messages = compacted.messages;
    st.enginePrompt = undefined;
    memoryReinjectAfterCompact(st);
    showCompactionSummary(st, compacted.summary);
    st.tokensUsed = estimateContextTokens(st.messages);
    logAction("compact_manual_end", {
      before,
      after: st.tokensUsed,
    });
    debugCall(config, "compaction", "manual_end", {
      before,
      after: st.tokensUsed,
    });
    chatNote(
      `Compaction complete: ${before.toLocaleString("en-US")} -> ` +
        `${st.tokensUsed.toLocaleString("en-US")} tokens.`,
      st,
    );
  } catch (error) {
    logAction("compact_manual_error", {
      message: (error as Error).message,
    });
    debugCall(config, "compaction", "manual_error", {
      message: (error as Error).message,
    });
    chatNote(`Compaction failed: ${(error as Error).message}`, st);
  } finally {
    st.compacting = false;
    saveCurrentSession(st);
    drawNow();
  }
}

export let rawMode = false;
// Held stdin tail when a bracketed paste (ESC[200~ ... ESC[201~) straddles
// chunk boundaries; re-fed with the next chunk before decoding.
let pasteFrag = "";
// Held trailing CR. A CRLF Enter can split across stdin chunks; decoding
// the CR eagerly submits, and the late LF then inserts a stray newline -
// Enter flickering between submit and newline, keyed by read timing. The CR
// waits 25ms for its LF; a lone CR (plain Enter) decodes right after, a
// delay on the submitting keypress only.
let crFrag = "";
let crFragTimer: ReturnType<typeof setTimeout> | null = null;
export let useAltScreen = Boolean((process.stdout as any).isTTY);
let cleaned = false;

/**
 * The tok/s readout in the status bar is computed off-thread: `speedworker.ts`
 * receives token samples while the model streams and posts back throttled speed
 * values. The main thread only stores the number and schedules a redraw, so a
 * burst of stream chunks never stalls the UI on the arithmetic. The session
 * average is the exception: the main thread owns the session totals (it folds
 * each finished request in with the provider's exact timings), so it computes
 * that one figure itself with `sessionAverage`.
 */

export function info(text: string): void {
  // Short one-line notices trail the status readout in yellow. Anything the
  // status row cannot show whole — multi-line command output (/help, /status,
  // /sessions ...) or a line longer than the terminal — goes to the chat
  // transcript instead, where it can actually be read.
  const cols = process.stdout.columns ?? 80;
  if (text.includes("\n") || text.length > cols) {
    chatNote(text);
    return;
  }
  setStatusNote(text, Math.min(10000, 4000 + text.length * 40));
}

/**
 * A note that stays in the chat transcript (kind "info") instead of the
 * transient status row — for turn results worth keeping in the history,
 * like compaction outcomes.
 */
export function chatNote(text: string, st: AppState = state): void {
  addEntry({ kind: "info", text }, st);
  drawNow();
}

// Release-update state for the About panel: checked once at startup, then
// refreshed whenever the menu opens while a check is not already running.

/**
 * Ask the provider what context window the model was actually loaded with
 * and adopt it as maxContext. Silent when the server does not expose it
 * (remote APIs, offline): the configured value stays as-is.
 */

/**
 * Ask the provider which model it actually serves and adopt that id, so a
 * fresh install points straight at the loaded model instead of the
 * baked-in default name. Only the untouched default (or an empty model)
 * is replaced: a model picked by hand stays until the user changes it.
 */
export function startModelDetection(force = false): Promise<string | null> {
  const probedUrl = config.providerUrl;
  return detectProviderModel(probedUrl).then((name) => {
    if (!name || config.providerUrl !== probedUrl) return null;
    const current = config.model.trim();
    if (!force && current && current !== DEFAULT_MODEL) {
      // A hand-picked name is never replaced silently, but a server that
      // now answers with a different model is worth saying out loud: it is
      // how a session ends up running on something other than what the
      // user thinks they are testing.
      if (name !== current) {
        debugCall(config, "api", "model_mismatch", { served: name, configured: current });
        info(`Provider now serves "${name}", but cucode requests "${current}". /model adopts the served one.`);
      }
      return null;
    }
    if (name === current) return name;
    debugCall(config, "api", "model_adopted", { from: current, to: name });
    config.model = name;
    const adoptedProfile = profileForModel(name);
    if (applyProfile(config, adoptedProfile)) {
      applySystemPrompt(state, true);
      if (adoptedProfile) info(`Model profile "${adoptedProfile.id}" applied for the adopted model.`);
    }
    saveConfig(config);
    const field = state.menu?.groups
      .flatMap((g) => g.fields)
      .find((f) => f.key === "model");
    if (field) field.value = name;
    info(`Model detected from provider: ${name}.`);
    drawNow();
    return name;
  });
}

// ---------------------------------------------------------------- MCP clients










export function cleanup(): void {
  if (cleaned) return;
  cleaned = true;

  // Retire this instance from the PID registry other windows consult.
  unregisterInstancePid();

  // Every open tab's conversation is persisted on exit, not just the active
  // one, and the folder's tab strip is recorded so the next start here reopens
  // exactly these sessions (see restoreTabLayout).
  for (const t of tabs) saveCurrentSession(t);
  saveTabLayout();

  const worker = takeSpeedWorker();

  worker?.terminate().catch(() => {});

  // External MCP servers: stdio children die with us, pending calls fail.
  for (const name of [...mcpConns.keys()]) closeMcpOne(name);

  if (rawMode) {
    try {
      (process.stdin as any).setRawMode(false);
    } catch {
      // ignore
    }
  }

  // Hand the keyboard back: pop the kitty disambiguate flag before the
  // other modes go dark, so the shell after us sees plain bytes again.
  popKittyKeyboard();
  process.stdout.write("\x1b[?2004l\x1b[?1006l\x1b[?1002l\x1b[?1000l");
  graphicsCleanup();
  // Show the cursor again and hand its shape/color back to the terminal.
  process.stdout.write("\x1b[?25h\x1b[0 q\x1b]112\x07");
  if (useAltScreen) {
    process.stdout.write("\x1b[?1049l");
    dumpTranscript();
  }
}

/**
 * Reprint the whole transcript on the main screen after leaving the alternate
 * screen. Without this the conversation vanishes on exit and the shell prompt
 * reappears where it was; with it the transcript stays visible and the shell
 * draws its command line at the bottom, right below the last line.
 */
function dumpTranscript(): void {
  try {
    saveCurrentSession();
    // The in-memory window may have been trimmed; the exit dump prints the
    // full history by paging the older entries back from the entry log.
    const older =
      state.pagedBase > 0 ? readSessionEntries(state.session.id).slice(0, state.pagedBase) : [];
    const lines = fitTranscript(
      older.length ? older.concat(state.entries) : state.entries,
      cols(),
      config,
      Number.MAX_SAFE_INTEGER,
    ).lines;
    if (!lines.length) return;
    const footer = `\x1b[90msession saved · cucode --resume ${state.session.id}\x1b[0m`;
    process.stdout.write(lines.join("\n") + "\n" + footer + "\n");
  } catch {
    // ignore: a broken dump must never block the exit path
  }
}

export function quit(code = 0): void {
  cleanup();
  // On Windows, stdout writes to a pseudo-terminal are asynchronous: exiting
  // immediately truncates the transcript dump. Wait for stdout to actually
  // drain - a fixed delay once outlived a big dump, cutting an escape
  // sequence mid-write and leaving the terminal parser hungry, so the next
  // BEL (e.g. the shell prompt's title OSC) rang as a bell.
  let done = false;
  const exitNow = (): void => {
    if (done) return;
    done = true;
    process.exit(code);
  };
  try {
    process.stdout.write("", exitNow);
  } catch {
    exitNow();
  }
  setTimeout(exitNow, 2000).unref?.(); // safety net if the drain callback stalls
}



export function handleKey(key: Key): void {
  // Mouse traffic (wheel, clicks, drag motion) must NOT disarm a pending ESC
  // interrupt: brushing the touchpad between the two ESC presses silently
  // reset the arm, so the second ESC only re-armed instead of aborting. Only
  // real keyboard input counts as "no longer consecutive".
  if (key.kind !== "esc" && key.kind !== "mouse") {
    state.escPending = false;
    if (escHintShown) {
      setEscHintShown(false);
      clearStatusNote();
    }
  }

  if (key.kind === "mouse") {
    handleMouse(key);
    return;
  }

  // Any keyboard activity drops the standing selection.
  if (selection) {
    setSelection(null);
    setSelecting(false);
    setPendingClick(null);
    setRmbAnchor(null);
  }

  if (state.confirm) {
    const pending = state.confirm;

    if (key.kind === "char") {
      const ch = key.ch.toLowerCase();
      if (ch === "y") {
        state.confirm = null;
        pending.resolve(true);
        drawNow();
        return;
      }
      if (ch === "n") {
        state.confirm = null;
        pending.resolve(false);
        drawNow();
        return;
      }
    }

    if (key.kind === "esc") {
      state.confirm = null;
      pending.resolve(false);
      drawNow();
      return;
    }

    if (key.kind === "enter") {
      // Enter is yes on prompts that asked for it (n/Y), no on the rest.
      state.confirm = null;
      pending.resolve(pending.enterYes === true);
      drawNow();
      return;
    }

    if (key.kind === "ctrl-c") {
      state.confirm = null;
      pending.resolve(false);
      if (state.streaming) state.abort?.abort();
      else quit(0);
      return;
    }

    if (key.kind === "ctrl-d") {
      state.confirm = null;
      pending.resolve(false);
      quit(0);
    }
    return;
  }

  // A shell output pane is an overlay on the conversation: Esc closes it and
  // shows the session again, before the streaming-interrupt logic sees it.
  if (key.kind === "esc" && state.jobView !== null) {
    exitJobView();
    return;
  }

  // The prompt editor is the topmost window: it owns the keyboard while up.
  if (state.promptEdit) {
    handlePromptKey(key);
    return;
  }

  // Every open window owns Esc while it is up — even mid-generation, when
  // inference keeps running behind it: Esc closes (or steps out of) the
  // window instead of counting toward the two-stage stop. Only once focus is
  // back on the running conversation does Esc arm the interrupt. The order
  // below mirrors the on-screen stacking: memory manager over the config
  // menu, then the shell picker, resume picker, @-file and next-steps
  // popups, and the image viewer.
  if (state.memoryPopup) {
    handleMemoryKey(key);
    return;
  }

  if (state.menu) {
    handleMenuKey(key);
    return;
  }

  // The tool-shell picker owns the keyboard while open (arrows/1/2 select,
  // Enter applies, Esc closes).
  if (shellPick) {
    handleShellPickKey(key);
    return;
  }

  // The resume picker is modal for navigation: arrows drive the selection,
  // Enter resumes, Esc closes. Typing is NOT swallowed — it lands in the
  // input line, so the picker simply stays up until you navigate, confirm,
  // or dismiss it (typing "/quit" + Enter quits instead of resuming).
  if (state.undoPopup) {
    if (key.kind === "esc") {
      closeUndoPopup();
      return;
    }
    if (key.kind === "enter") {
      // Typed something? Enter still runs it; the picker just steps aside.
      if (!state.input.trim()) {
        acceptUndoPopup();
        return;
      }
      state.undoPopup = null;
      submit();
      return;
    }
    if (key.kind === "char" && (key.ch === "f" || key.ch === "F")) {
      forkUndoPopup();
      return;
    }
    if (key.kind === "up") {
      moveUndoPopup(-1);
      return;
    }
    if (key.kind === "down") {
      moveUndoPopup(1);
      return;
    }
    if (key.kind === "pageup") {
      moveUndoPopup(-5);
      return;
    }
    if (key.kind === "pagedown") {
      moveUndoPopup(5);
      return;
    }
    if (key.kind === "home") {
      state.undoPopup.index = 0;
      drawNow();
      return;
    }
    if (key.kind === "end") {
      state.undoPopup.index = state.undoPopup.items.length - 1;
      drawNow();
      return;
    }
    // Other printable keys fall through to the input line; the picker
    // stays up so a typed command can still be run.
    drawNow();
    return;
  }

  if (state.sessionPopup) {
    if (key.kind === "esc") {
      closeSessionPopup();
      return;
    }
    if (key.kind === "enter") {
      // With an empty input line Enter confirms the highlighted row; once the
      // user has typed something (e.g. "/quit"), Enter runs that instead and
      // dismisses the picker.
      if (!state.input.trim()) {
        acceptSessionPopup();
        return;
      }
      state.sessionPopup = null;
      submit();
      return;
    }
    if (key.kind === "up") {
      moveSessionPopup(-1);
      return;
    }
    if (key.kind === "down") {
      moveSessionPopup(1);
      return;
    }
    if (key.kind === "pageup") {
      moveSessionPopup(-5);
      return;
    }
    if (key.kind === "pagedown") {
      moveSessionPopup(5);
      return;
    }
    if (key.kind === "home") {
      state.sessionPopup.index = 0;
      drawNow();
      return;
    }
    if (key.kind === "end") {
      state.sessionPopup.index = state.sessionPopup.items.length - 1;
      drawNow();
      return;
    }
    // Fall through: printable keys and cursor/editing keys act on the input
    // line while the picker stays up.
  }

  if (state.filePopup) {
    if (key.kind === "esc") {
      state.filePopup = null;
      drawNow();
      return;
    }

    if (key.kind === "enter") {
      acceptFilePopup(true);
      return;
    }

    if (key.kind === "tab") {
      acceptFilePopup(false);
      return;
    }

    if (key.kind === "up" || key.kind === "down") {
      moveFilePopup(key.kind === "up" ? -1 : 1);
      return;
    }
  }

  if (state.suggestions && !state.filePopup) {
    if (key.kind === "esc") {
      state.suggestions = null;
      drawNow();
      return;
    }

    if (key.kind === "enter" && !state.input.trim()) {
      acceptSuggestion(state.suggestions.index);
      return;
    }

    // With an empty input line the arrows drive the popup; once the user is
    // typing they keep their history-navigation meaning.
    if ((key.kind === "up" || key.kind === "down") && !state.input) {
      const n = state.suggestions.items.length;
      const step = key.kind === "up" ? -1 : 1;
      state.suggestions.index = (state.suggestions.index + step + n) % n;
      drawNow();
      return;
    }
  }

  // Image popup: modal navigation keys (zoom, pan, open externally); typing
  // anything else falls through to the input line, same philosophy as the
  // session picker. Zoom re-decodes a 1/zoom source crop at the same pixel
  // budget, so detail actually appears — the terminal cannot add it.
  if (state.imagePopup) {
    const p = state.imagePopup;
    if (key.kind === "esc") {
      state.imagePopup = null;
      drawNow();
      return;
    }
    if (key.kind === "char" && key.ch === "s") {
      sendPopupViewToModel();
      return;
    }
    if (key.kind === "char" && key.ch === "o") {
      openImageExternally(p.path);
      return;
    }
    if (key.kind === "char" && (key.ch === "+" || key.ch === "=" || key.ch === "-" || key.ch === "_" || key.ch === "0")) {
      adjustPopupView(key.ch === "0" ? 1 : key.ch === "-" || key.ch === "_" ? p.zoom / 1.5 : p.zoom * 1.5);
      return;
    }
    if (p.crop && (key.kind === "up" || key.kind === "down" || key.kind === "left" || key.kind === "right")) {
      const fx = key.kind === "left" ? -0.25 : key.kind === "right" ? 0.25 : 0;
      const fy = key.kind === "up" ? -0.25 : key.kind === "down" ? 0.25 : 0;
      adjustPopupView(p.zoom, p.cx + p.crop.w * fx, p.cy + p.crop.h * fy);
      return;
    }
  }

  // Only now — with every open window dismissed and none of them holding the
  // keyboard — does ESC belong to the conversation: during streaming it arms
  // the two-stage stop. The confirm prompt stays first because it is a modal
  // that pauses the turn.
  if (key.kind === "esc" && state.streaming) {
    if (state.escPending) {
      state.escPending = false;
      setEscHintShown(false);
      state.abort?.abort();
      info("Interrupting generation.");
    } else {
      state.escPending = true;
      setEscHintShown(true);
      setStatusNote("Press ESC again to interrupt.", 0);
    }
    return;
  }

  if (key.kind === "esc") {
    if (state.compacting) {
      info("Compaction in progress. ESC opens the config menu when idle.");
      return;
    }
    openMenu();
    return;
  }

  if (key.kind === "shift-enter") {
    state.input = state.input.slice(0, state.cursor) + "\n" + state.input.slice(state.cursor);
    state.cursor += 1;
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "enter") {
    submit();
    return;
  }

  if (key.kind === "ctrl-c") {
    if (state.streaming) {
      state.abort?.abort();
    } else {
      quit(0);
    }
    return;
  }

  if (key.kind === "ctrl-d") {
    quit(0);
    return;
  }

  if (key.kind === "ctrl-r") {
    recoverQueuedMessage();
    return;
  }

  if (key.kind === "backspace") {
    if (state.cursor > 0) {
      const from = prevCluster(state.input, state.cursor);
      state.input = state.input.slice(0, from) + state.input.slice(state.cursor);
      state.cursor = from;
    }
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "insert") {
    // Insert/overwrite toggle, classic-editor style: the cursor changes
    // shape (drawn by renderInputBox + the terminal cursor style in drawNow)
    // and typing replaces instead of shifting text right.
    state.overwrite = !state.overwrite;
    cursorBlinkOn = true;
    info(state.overwrite ? "Overwrite: typing replaces the character under the cursor." : "Insert: typing inserts before the cursor.");
    drawNow();
    return;
  }

  if (key.kind === "delete") {
    if (state.cursor < state.input.length) {
      const to = nextCluster(state.input, state.cursor);
      state.input = state.input.slice(0, state.cursor) + state.input.slice(to);
    }
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "paste") {
    // Insert the block literally; a trailing newline from the clipboard is
    // dropped so the user still decides when to submit.
    const pasted = stripControls(key.text.replace(/\r\n?/g, "\n")).replace(/\n+$/, "");
    if (!pasted) return;
    state.input = state.input.slice(0, state.cursor) + pasted + state.input.slice(state.cursor);
    state.cursor += pasted.length;
    refreshFilePopup(pasted.includes("@"));
    drawInputOnly();
    return;
  }

  if (key.kind === "char") {
    if (state.overwrite && state.cursor < state.input.length) {
      // Overwrite: drop the cluster under the cursor, then write over it.
      const to = nextCluster(state.input, state.cursor);
      state.input = state.input.slice(0, state.cursor) + key.ch + state.input.slice(to);
    } else {
      state.input = state.input.slice(0, state.cursor) + key.ch + state.input.slice(state.cursor);
    }
    state.cursor += key.ch.length;
    refreshFilePopup(key.ch === "@");
    drawInputOnly();
    return;
  }

  if (key.kind === "left") {
    state.cursor = prevCluster(state.input, state.cursor);
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "right") {
    state.cursor = nextCluster(state.input, state.cursor);
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "ctrl-left") {
    state.cursor = snapToCluster(state.input, previousWordStart(state.input, state.cursor));
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "ctrl-right") {
    state.cursor = snapToCluster(state.input, nextWordEnd(state.input, state.cursor));
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "shift-up") {
    // With a message waiting, shift-↑ pulls it back into the input box for
    // editing; otherwise it behaves like plain up (history).
    if (state.queue.length > 0) {
      recoverQueuedMessage();
    } else {
      navigateHistory(-1);
    }
    return;
  }

  if (key.kind === "up") {
    navigateHistory(-1);
    return;
  }

  if (key.kind === "down") {
    navigateHistory(1);
    return;
  }

  if (key.kind === "tab") {
    completeSlashCommand();
    return;
  }

  if (key.kind === "pageup") {
    scrollUp(rows() - 3);
    return;
  }

  if (key.kind === "pagedown") {
    state.scrollOffset = Math.max(0, state.scrollOffset - (rows() - 3));
    drawNow();
    return;
  }

  // Home/End drive the input caret; Ctrl+Home/End scroll the chat to its
  // ends (the session's beginning / newest message).
  if (key.kind === "home") {
    state.cursor = 0;
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "end") {
    state.cursor = state.input.length;
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "ctrl-home") {
    scrollUp(Number.MAX_SAFE_INTEGER);
    return;
  }

  if (key.kind === "ctrl-end") {
    state.scrollOffset = 0;
    drawNow();
    return;
  }

  // Left/right/up/down/ctrl-left/ctrl-right are handled above.
}

export function submit(): void {
  const line = state.input;
  state.slashCycle = null; // the submitted line leaves the input: end the cycle
  if (!line.trim()) {
    drawNow();
    return;
  }

  if (line.startsWith("/")) {
    state.input = "";
    state.cursor = 0;
    handleSlash(line);
    return;
  }

  if (state.streaming || state.compacting) {
    const prompt = line.trim();
    // All additions combine into ONE queued message: the model receives a
    // single follow-up prompt when the current turn finishes. Background
    // shell results never enter this queue (they wait in pendingShell).
    const merged = state.queue.length > 0;
    if (merged) {
      state.queue[state.queue.length - 1] += `\n${prompt}`;
    } else {
      state.queue.push(prompt);
    }
    state.history.push(prompt);
    state.historyIndex = state.history.length;
    state.input = "";
    state.cursor = 0;
    logAction("queue_queued", {
      prompt: redactSecrets(prompt, config),
      pending: state.queue.length,
    });
    debugCall(config, "queue", "queued", {
      prompt: redactSecrets(prompt, config),
      pending: state.queue.length,
    });
    info(merged ? "Added to queue." : `Queued (${state.queue.length} pending).`);
    return;
  }

  const prompt = line.trim();
  state.history.push(prompt);
  state.historyIndex = state.history.length;

  state.input = "";
  state.cursor = 0;
  state.scrollOffset = 0;
  submitPrompt(prompt);
}

export function recoverQueuedMessage(): void {
  const message = state.queue.pop();
  if (message === undefined) {
    info("Queue is empty.");
    return;
  }
  // Keep anything already typed: the recovered message is appended below it.
  state.input = state.input.trim() ? `${state.input}\n${message}` : message;
  state.cursor = state.input.length;
  logAction("queue_recovered", {
    message: redactSecrets(message, config),
    pending: state.queue.length,
  });
  debugCall(config, "queue", "recovered", {
    message: redactSecrets(message, config),
    pending: state.queue.length,
  });
  info(`Recovered queued message (${state.queue.length} pending).`);
}

export function parsePositiveInt(value: string): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Clock for picker rows: turns that predate stamps show a blank column. */
export function entryClockStamp(entry: Entry | undefined): string {
  return entry && typeof entry.t === "number" ? new Date(entry.t).toTimeString().slice(0, 8) : "";
}


export function parseNonNegativeInt(value: string): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}


interface FileReference {
  raw: string;
  path: string;
}

export function parseFileReferences(text: string): FileReference[] {
  const refs: FileReference[] = [];
  const pattern = /(^|\s)@(?:"([^"]+)"|'([^']+)'|([^\s]+))/g;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    const path = (match[2] ?? match[3] ?? match[4] ?? "").replace(/[;,]+$/, "");
    if (!path) continue;
    refs.push({ raw: match[0].trim(), path });
  }

  return refs;
}

/**
 * Background shell results are delivered as tool output, not as user turns.
 * The notice format is minted by onShellBackgrounded, so the prefix is a
 * reliable structural marker (unlike anything a user might type).
 */
export function isShellNotice(text: string): boolean {
  return /^\[shell \d+ finished: /.test(text);
}


function attachInput(): void {
  const stdin = process.stdin as any;

  if (typeof stdin.setRawMode === "function") {
    try {
      stdin.setRawMode(true);
      rawMode = true;
    } catch {
      rawMode = false;
    }

    // Bracketed paste: the terminal wraps pastes in ESC[200~/ESC[201~ so
    // pasted newlines insert instead of submitting, and multi-line pastes
    // land in the input box as one block.
    if (rawMode) process.stdout.write("\x1b[?2004h");

    stdin.resume();
    stdin.on("data", (buffer: Buffer) => {
      let text = Buffer.isBuffer(buffer) ? buffer.toString("utf8") : String(buffer);

      // Startup graphics probe: swallow only bytes that could be query
      // replies; anything else ends the probe and replays as keys instantly.
      // An empty buffer keeps waiting (replies may arrive chunk by chunk);
      // the 600ms timer settles terminals that answer partially or not at all.
      if (graphicsProbe) {
        graphicsProbe.buf += text;
        graphicsProbe.buf = feedProbeReplies(graphicsProbe.res, graphicsProbe.buf);
        const p = graphicsProbe;
        if (p.res.done || (p.buf.length > 0 && !couldBeReplyPrefix(p.buf))) {
          finishGraphicsProbe();
        }
        return;
      }

      if (crFrag) {
        text = crFrag + text;
        crFrag = "";
        if (crFragTimer) {
          clearTimeout(crFragTimer);
          crFragTimer = null;
        }
      }
      // Bracketed paste: a paste can straddle stdin chunk boundaries, so an
      // unterminated ESC[200~ tail is held and re-fed with the next chunk.
      if (pasteFrag) {
        text = pasteFrag + text;
        pasteFrag = "";
      }
      const pStart = text.lastIndexOf("\x1b[200~");
      if (pStart !== -1 && text.indexOf("\x1b[201~", pStart) === -1) {
        pasteFrag = text.slice(pStart);
        text = text.slice(0, pStart);
      }

      if (text.endsWith("\r")) {
        crFrag = "\r";
        text = text.slice(0, -1);
        crFragTimer = setTimeout(() => {
          crFragTimer = null;
          crFrag = "";
          handleKey({ kind: "enter" });
        }, 25);
        crFragTimer.unref?.();
      }

      for (const key of decodeKeys(text)) handleKey(key);
    });
    return;
  }

  // Fallback for environments where Bun cannot provide raw mode.
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  rl.on("line", (line) => {
    for (const key of decodeKeys(line)) handleKey(key);
    handleKey({ kind: "enter" });
  });
  rl.on("close", () => {
    if (state.streaming) {
      state.abort?.abort();
      setTimeout(() => quit(0), 100);
    } else {
      quit(0);
    }
  });
}

/**
 * `cucode --resume <id|name|last>` (or `--resume=<id>`, or the short form
 * `-r`) resumes a saved session at startup, mirroring the /resume slash
 * command. The id printed by the exit footer is exactly what this flag
 * expects. With no id — bare `--resume` / `-r`, or one followed by another
 * flag — a picker popup opens over the chat listing the most recently
 * updated sessions. The sessions dir is global (shared across projects and
 * smoke tests), so silently resuming the single newest snapshot often lands
 * on a mock test session instead of the one the user meant.
 */
function startupResumeArg(): string | null {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--resume" || arg === "-r") {
      const next = argv[i + 1];
      return next && !next.startsWith("-") ? next : "";
    }
    if (arg.startsWith("--resume=")) return arg.slice("--resume=".length) || "";
    if (arg.startsWith("-r=")) return arg.slice("-r=".length) || "";
  }
  return null;
}

/**
 * `cucode "fix the build"` seeds the input box at startup. Every argv token
 * that is not a flag — and not consumed as the value of --resume — is joined
 * with spaces and placed in the box, ready for the user to review and press
 * Enter. Nothing is sent automatically.
 */
function startupPositionalPrompt(): string | null {
  const argv = process.argv.slice(2);
  const parts: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--resume" || arg === "-r") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) i += 1; // consumed as the resume id
      continue;
    }
    if (arg.startsWith("--resume=") || arg.startsWith("-r=")) continue;
    if (!arg.startsWith("-")) parts.push(arg);
  }
  return parts.length ? parts.join(" ") : null;
}

const KNOWN_FLAGS = ["--resume", "-r", "--help", "-h", "--version", "-v", "--no-open"];


/** `cucode --help` / `-h`: print usage on plain stdout and exit, no TUI. */
function hasHelpFlag(): boolean {
  return process.argv.slice(2).some((arg) => arg === "--help" || arg === "-h");
}

/** `cucode --version` / `-v`: print the package.json version and exit. */
function hasVersionFlag(): boolean {
  return process.argv.slice(2).some((arg) => arg === "--version" || arg === "-v");
}

/** Edit distance, used only to suggest a fix for mistyped flags. */
function flagDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const curr = [i];
    for (let j = 1; j <= b.length; j += 1) {
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = curr;
  }
  return prev[b.length];
}

/**
 * Command-line flags cucode does not know about, each annotated with a
 * "did you mean" hint when a known flag is one or two keystrokes away. They
 * are reported at startup and then ignored, so a typo like `--resum` does not
 * silently drop the user into a fresh session.
 */
function unknownStartupFlags(): string[] {
  const notes: string[] = [];
  for (const arg of process.argv.slice(2)) {
    if (!arg.startsWith("-")) continue;
    const name = arg.split("=")[0].toLowerCase();
    if (KNOWN_FLAGS.includes(name)) continue;
    const suggestion = KNOWN_FLAGS
      .map((flag) => ({ flag, distance: flagDistance(name, flag) }))
      .filter((c) => c.distance <= 2)
      .sort((a, b) => a.distance - b.distance)[0];
    notes.push(suggestion ? `${arg} (did you mean ${suggestion.flag}?)` : arg);
  }
  return notes;
}

export function start(): void {
  if (hasHelpFlag()) {
    // Plain stdout, before any terminal setup: the usage text stays readable
    // in scrollback and the shell prompt lands right below it.
    process.stdout.write(USAGE + "\n");
    setTimeout(() => process.exit(0), 150);
    return;
  }

  // `cucode web`: same config, same sessions, same palette, over HTTP. 
  // Opens the system browser straight at the app unless --no-open says otherwise.
  if (process.argv[2] === "web") {
    const args = process.argv.slice(3);
    const portArg = args.find((a) => /^[0-9]+$/.test(a));
    startWebServer({
      port: portArg ? Number(portArg) : undefined,
      open: !args.includes("--no-open"),
    });
    return;
  }
  if (hasVersionFlag()) {
    process.stdout.write(`cucode ${appVersion()}\n`);
    setTimeout(() => process.exit(0), 150);
    return;
  }

  // Announce ourselves to other instances: the shell approval gate protects
  // every registered PID, so a kill in one window cannot down another window's
  // session unasked. Removed again in cleanup().
  registerInstancePid();
  // Config live-sync with cucode web: watch the shared file from here too.
  startConfigFileWatch();
  // Then record our ancestor chain, which is what lets a *sibling* instance
  // recognise a process we started as ours: the chain is the only trace left
  // once the shell job that launched it has exited. The probe costs a process
  // table query, so it runs behind the first frame instead of delaying it.
  void refreshProcessTable()
    .then(() => setInstanceLineage(ancestorChain(process.pid)))
    .catch(() => {});

  // Tabs are per folder: reopen the strip that was left open in this
  // directory, unless an explicit --resume picks the starting session (that
  // flag is a deliberate choice, so it wins and the saved strip stays put
  // until this run's own tabs are written on exit).
  const resumeArg = startupResumeArg();
  if (resumeArg === null) restoreTabLayout();

  logAction("session_start", {
    id: state.session.id,
    name: state.session.name,
  });

  if (useAltScreen) process.stdout.write("\x1b[?1049h\x1b[?25h");
  applyMouseCapture();
  const unknownFlags = unknownStartupFlags();
  if (unknownFlags.length) {
    info(
      `Ignoring unknown flag${unknownFlags.length > 1 ? "s" : ""}: ` +
        `${unknownFlags.join(", ")}. Known: --resume [id], -r, --help, -h, --version, -v.`,
    );
  }
  if (resumeArg !== null) resumeSession(resumeArg);
  const seedPrompt = startupPositionalPrompt();
  if (seedPrompt !== null) {
    state.input = seedPrompt;
    state.cursor = seedPrompt.length;
  }
  attachInput();
  startGraphicsProbe();
  startUpdateCheck();
  startContextDetection();
  // Enabled MCP servers connect in the background: their tools join the
  // model's list as soon as the handshake lands, never blocking startup.
  connectMcpAll();
  drawNow();

  // Animated status spinner: while a turn is streaming or background shell
  // jobs are running, redraw on a slow tick so the braille frame advances.
  // The render cache makes each tick a single-row update; unref keeps the
  // timer from holding the process open.
  const spinnerTick = setInterval(() => {
    if (state.streaming || state.compacting || runningShellJobCount() > 0) drawNow();
  }, 150);
  spinnerTick.unref?.();

  // Overwrite-mode cursor blink: the real terminal cursor is hidden, so the
  // ▒ block in the input box toggles on a classic 500ms half-period. The
  // render diff turns each flip into a single-row update.
  const cursorBlinkTick = setInterval(() => {
    if (!state.overwrite) return;
    if (state.menu || state.sessionPopup || state.undoPopup || state.memoryPopup || state.confirm || state.imagePopup || shellPick) return;
    cursorBlinkOn = !cursorBlinkOn;
    drawNow();
  }, 500);
  cursorBlinkTick.unref?.();

  process.stdout.on("resize", requestRender);
  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    if (state.streaming) state.abort?.abort();
    else quit(0);
  });
}

start();
