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

const SLASH_COMMANDS = [
  "help",
  "quit",
  "exit",
  "clear",
  "undo",
  "config",
  "reload",
  "menu",
  "model",
  "models",
  "mcp",
  "url",
  "key",
  "shell",
  "maxctx",
  "reasoning",
  "think",
  "shellmode",
  "maxsteps",
  "maxtoolcalls",
  "maxrepeat",
  "reserve",
  "toolchars",
  "outside",
  "retries",
  "compact",
  "compactcfg",
  "queue",
  "sessions",
  "session",
  "resume",
  "new",
  "save",
  "debug",
  "actions",
  "memory",
  "guard",
  "system",
  "visionprompt",
  "status",
  "tools",
];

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

interface AppState {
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

let config: Config = loadConfig();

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
  fileIndex = null;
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
function applyMouseCapture(): void {
  process.stdout.write(
    config.mouseCapture
      ? "\x1b[?1000h\x1b[?1002h\x1b[?1006h"
      : "\x1b[?1006l\x1b[?1002l\x1b[?1000l",
  );
}

// In-app text selection: LMB or RMB press arms a drag; dragging highlights the
// rectangle (inverse video). Releasing the left button only selects - the
// highlight stands until the next click. The right button (drag or plain
// click on a standing selection) copies it to the clipboard. A plain left
// click (no drag) runs the normal click action. This keeps select+copy
// working even while mouse capture is on.
let selection: ScreenSelection | null = null;
let selecting = false;
let selectionDragged = false;
let pendingClick: { x: number; y: number } | null = null;
/** Right-button drag start point; the selection only forms once a drag moves. */
let rmbAnchor: { x: number; y: number } | null = null;
/** The last drawn screen rows (pre-highlight), for text extraction. */
let screenLines: string[] = [];

// Transient status-row notice (copy confirmations and similar ephemera). It
// lives on the bottom status line instead of the chat transcript and expires
// on its own, so it never shifts the conversation.
let statusNote: string | null = null;
let statusNoteTimer: ReturnType<typeof setTimeout> | null = null;

// True while the armed-ESC hint is the standing (untimed) notice: any other
// note replaces it, and disarming the interrupt clears it.
let escHintShown = false;

function setStatusNote(text: string, ms = 4000): void {
  // The status row is a single line, so fold newlines and repeated spaces.
  statusNote = stripControls(text).replace(/\s+/g, " ").trim();
  if (statusNoteTimer) {
    clearTimeout(statusNoteTimer);
    statusNoteTimer = null;
  }
  // ms <= 0 keeps the note up until the next one replaces it: used for the
  // armed-ESC hint, which stays valid as long as the arm is.
  if (ms > 0) {
    escHintShown = false;
    statusNoteTimer = setTimeout(() => {
      statusNote = null;
      statusNoteTimer = null;
      drawNow();
    }, ms);
  }
  drawNow();
}

function clearStatusNote(): void {
  statusNote = null;
  if (statusNoteTimer) {
    clearTimeout(statusNoteTimer);
    statusNoteTimer = null;
  }
  drawNow();
}

let nextTabUid = 1;

/** A fresh conversation state; each browser-style tab owns exactly one. */
function createState(name?: string): AppState {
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
const tabs: AppState[] = [createState()];
let activeTab = 0;
// First visible tab when the header strip overflows the terminal width;
// the ◀/▶ arrows move it. Pure view state, shared by all tabs.
let tabScroll = 0;
// Blink phase of the emulated overwrite cursor (the real terminal cursor
// is hidden in that mode, so the ▒ block blinks on a timer instead).
let cursorBlinkOn = true;
// Last cursor style written to the terminal, so drawNow only re-emits the
// DECSCUSR/OSC sequences when the mode actually flips.
let lastCursorStyle = "";
// Which tok/s figure the status bar shows: the session average (every token
// generated over the total generation time) or the recent-window live speed.
// Clicking the tok/s segment flips it.
let speedMode: "avg" | "live" = "avg";
// Open tool-shell picker (index 0 = Git Bash, 1 = PowerShell), opened by
// clicking the status row's shell segment. Global: config.shell is global.
let shellPick: { index: number } | null = null;
let state: AppState = tabs[activeTab];

setMemorySource(state.session.name);
applySystemPrompt();
// Session auto-naming state lives on each tab (AppState.titleState): "default"
// = still the generated timestamp name, "heuristic" = titled from the first
// prompt (a model call may refine it), "model" = titled by the model,
// "manual" = user renamed it (auto stops).
let fileIndex: string[] | null = null;

const FILE_POPUP_LIMIT = 10;

// Memory tools are an internal mechanism: their calls/results stay in the message
// history the model sees, but are never rendered in the user-facing transcript.
const MEMORY_TOOLS = new Set(["remember", "recall"]);

// Call-argument blobs longer than this render as a collapsed box (matching the
// tool-result boxes' FILE_BOX_MAX_LINES preview budget) instead of flooding the
// transcript with e.g. a 200-line write_file content argument.
const CALL_BOX_LINE_LIMIT = 8;

function logAction(event: string, data?: unknown): void {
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
function systemPromptText(st: AppState): string {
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
function memorySavedThisSession(st: AppState, row: MemoryRow, announce = true): void {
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
function applySystemPrompt(st: AppState = state, force = false): void {
  if (!force && st.messages.some((message) => message.role === "user")) return;
  st.messages[0] = { role: "system", content: systemPromptText(st) };
  st.tokensUsed = estimateContextTokens(st.messages);
}

/** Re-arm the memory injection after a compaction (manual or automatic). */
function memoryReinjectAfterCompact(st: AppState): void {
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
function showCompactionSummary(st: AppState, summary: string): void {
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
function memoryChanged(summary: string, detail?: unknown): void {
  applySystemPrompt();
  saveCurrentSession();
  logAction("memory_change", { change: summary, detail });
  debugCall(config, "memory", "change", { change: summary, detail });
}

function saveCurrentSession(st: AppState = state): void {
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

function restoreSession(record: SessionRecord, st: AppState = state): void {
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
function refineSessionTitle(st: AppState = state): void {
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
function tabIsEmpty(st: AppState): boolean {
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
function headerTabs(): TabInfo[] {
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
  selection = null;
  pendingClick = null;
  setMemorySource(state.session.name);
  applySystemPrompt();
}

/** Save the current tab and switch to an existing one. */
function switchTab(i: number): void {
  if (i < 0 || i >= tabs.length || i === activeTab) return;
  saveCurrentSession();
  activateTab(i);
  saveTabLayout();
  drawNow();
}

/** Push a fresh AppState as a new tab and make it active. */
function openTab(st: AppState): void {
  saveCurrentSession();
  tabs.push(st);
  activateTab(tabs.length - 1);
  saveTabLayout();
}

/** Close tab i: save it, abort any in-flight turn, kill its shell jobs. */
function closeTab(i: number): void {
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
function startNewSession(name?: string): void {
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
function saveTabLayout(): void {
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
function formatSessionTime(iso: string): string {
  return iso.length >= 16 ? `${iso.slice(0, 10)} ${iso.slice(11, 16)}` : iso || "unknown";
}

/** How many sessions the resume picker lists (newest first). */
const SESSION_PICKER_LIMIT = 20;

/** Open the centered resume-session picker over the chat. */
function openSessionPopup(sessions: SessionRecord[]): void {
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

function closeSessionPopup(): void {
  state.sessionPopup = null;
  drawNow();
}

function moveSessionPopup(step: number): void {
  const popup = state.sessionPopup;
  if (!popup || popup.items.length === 0) return;
  const n = popup.items.length;
  popup.index = (popup.index + step + n) % n;
  drawNow();
}

/** Resume the highlighted picker row; re-reads the record from disk. */
function acceptSessionPopup(): void {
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

function applyResumedSession(chosen: SessionRecord): void {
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

function resumeSession(arg: string): void {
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
    chosen = sessions[0];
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

function ensureFileIndex(): string[] {
  if (fileIndex === null) {
    fileIndex = collectWorkspaceFiles(process.cwd());
  }
  return fileIndex;
}

/**
 * Find the `@` token immediately before the cursor. The query is the text
 * after `@` up to the cursor, so editing or deleting changes the match list.
 */
function fileQueryAtCursor(): { start: number; query: string } | null {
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

function refreshFilePopup(openIfNew = false): void {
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

function moveFilePopup(direction: -1 | 1): void {
  const popup = state.filePopup;
  if (!popup || popup.matches.length === 0) return;

  popup.index = (popup.index + direction + popup.matches.length) % popup.matches.length;
  drawNow();
}

function acceptFilePopup(submitAfter = false): void {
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
function parseSuggestions(text: string): { items: SuggestionItem[]; stripped: string } {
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
function splitSuggestion(label: string): SuggestionItem {
  const match = /^(.{2,60}?)\s*(?:[—–]{1,2}|-{1,2}|:)\s+(.+)$/.exec(label);
  if (match?.[2]) return { title: match[1].trim(), detail: match[2].trim() };
  return { title: label, detail: "" };
}

function acceptSuggestion(index: number): void {
  const popup = state.suggestions;
  if (!popup) return;
  const selected = popup.items[index] ?? popup.items[popup.index];
  if (!selected) return;
  const prompt = selected.detail
    ? `${selected.title} — ${selected.detail}`
    : selected.title;
  logAction("suggestion_accepted", { index, text: redactSecrets(prompt, config) });
  state.suggestions = null;
  state.input = prompt;
  state.cursor = prompt.length;
  submit();
}

function formatConversationForSummary(messages: ChatMessage[]): string {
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

async function compactMessages(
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

function compactionTriggerTokens(cfg: Config): number {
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
function contextTokensGuard(st: AppState): number {
  const est = estimateContextTokens(st.messages);
  const seen = st.enginePrompt;
  if (!seen || st.messages.length < seen.messages) return est;
  return Math.max(est, seen.tokens + estimateContextTokens(st.messages.slice(seen.messages)));
}

async function compactNow(): Promise<void> {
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

let rawMode = false;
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
let useAltScreen = Boolean((process.stdout as any).isTTY);
let cleaned = false;
let renderTimer: ReturnType<typeof setTimeout> | null = null;
let lastLines: string[] = [];
let lastRows = 0;
let lastCols = 0;
let lastSixelJobs: { row: number; id: number }[] = [];
let lastTranscriptLength = 0;
let clickRegions: ClickRegion[] = [];
let scrollbarInfo: ScrollbarInfo | null = null;

function cols(): number {
  return Math.max(20, Number(process.stdout.columns) || Number(process.env.COLUMNS) || 100);
}

function rows(): number {
  return Math.max(8, Number(process.stdout.rows) || Number(process.env.LINES) || 30);
}

/**
 * Transcript render cache. Scrolling only changes the viewport slice, so the
 * rendered lines are memoized per (entries revision, width, config) and
 * re-slicing them is O(viewport). Without this every scroll keystroke
 * re-rendered the entire history — several times per keypress, which is what
 * made long sessions crawl.
 */
interface TranscriptCache {
  key: string;
  full: TranscriptRender;
  narrow: TranscriptRender | null;
}

let transcriptCache: TranscriptCache | null = null;

/** In-memory transcript window: older lines are evicted and paged from the log. */
const TRANSCRIPT_WINDOW_LINES = 500;
const PAGING_BATCH_LINES = 500;

function bumpTranscript(st: AppState = state): void {
  st.entriesRev += 1;
}

/** Push a finalized entry: stamp, memory + append-only log + cache invalidation. */
function addEntry(entry: Entry, st: AppState = state): void {
  if (entry.t === undefined) entry.t = Date.now();
  st.entries.push(entry);
  appendSessionEntry(st.session.id, entry);
  bumpTranscript(st);
}

/**
 * The shell output pane: while a subtask tab is open on this tab, the
 * transcript area shows the job itself — what it is, how long it has run and
 * what it has printed — instead of the conversation. These entries are
 * synthetic (never logged to the session), and the revision string changes
 * whenever the pane's content does, so the render cache refreshes with it.
 */
function jobViewEntries(st: AppState): { entries: Entry[]; revision: string } | null {
  const id = st.jobView;
  if (id === null) return null;
  const owned = shellJobs.get(id);
  if (!owned || owned.owner !== st) return null;
  const job = owned.job;
  // startedAt 0: the job is stacked behind the parallel-task cap, not
  // executing yet, so there is no elapsed time to show.
  const elapsedS = job.startedAt
    ? Math.max(0, Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000))
    : 0;
  const phase = job.killed
    ? "stopped"
    : job.done
      ? `done in ${elapsedS}s`
      : job.startedAt === 0
        ? "queued (waiting for a free task slot)"
        : `running ${elapsedS}s`;
  const output = (job.done ? job.result : job.tail) || "(no output)";
  return {
    entries: [
      {
        kind: "info",
        text:
          `shell ${job.id} · ${shellJobLabel(job.command)} · ${phase}\n` +
          `$ ${job.command.replace(/\s+/g, " ")}`,
      },
      { kind: "tool", text: output, t: job.startedAt || undefined },
      {
        kind: "info",
        text: job.done
          ? "Finished. Press Esc or click a session tab to go back to the conversation."
          : "Still running. Press Esc or click a session tab to go back to the conversation.",
      },
    ],
    revision: `${phase}|${output.length}`,
  };
}

function getTranscriptRender(c: number, area: number): TranscriptRender {
  const view = jobViewEntries(state);
  // Every config value renderTranscript reads must be in the key, or a saved
  // change is invisible: the transcript is served from the cache until some
  // other knob moves. Diff layout is the classic case - saving it adds no
  // entry (the confirmation is a status line), so entriesRev holds still and
  // the chat keeps drawing the old layout, looking unsaved.
  const knobs =
    `${config.showReasoning ? 1 : 0}${config.ambiguousWide ? 1 : 0}|${config.userNick}|${config.diffMode}`;
  const key = view
    ? `${state.uid}|job|${state.jobView}|${view.revision}|${c}|${knobs}`
    : `${state.uid}|${state.entriesRev}|${c}|${knobs}`;
  if (!transcriptCache || transcriptCache.key !== key) {
    const full = renderTranscriptDetailed(view ? view.entries : state.entries, c, config);
    transcriptCache = { key, full: { ...full, width: c, showBar: false }, narrow: null };
  }
  const cache = transcriptCache;
  if (area <= 0 || cache.full.lines.length <= area) return cache.full;
  if (!cache.narrow) {
    const narrower = renderTranscriptDetailed(
      view ? view.entries : state.entries,
      Math.max(1, c - 2),
      config,
    );
    cache.narrow = { ...narrower, width: Math.max(1, c - 2), showBar: true };
  }
  return cache.narrow;
}

/**
 * Keep memory bounded: once the user is back at the live bottom, entries
 * whose lines have scrolled far above the viewport are dropped from
 * state.entries. They remain in the append-only .entries log and page back
 * in on scroll-up. evictFloor protects entries of the in-flight step that
 * have not been logged yet.
 */

/**
 * Streaming entries are pushed empty and mutated per chunk; they join the
 * append-only log only once their text is final (step end or turn abort).
 * The pending list and its flush live inside runTurn: each streaming tab
 * logs to its own session, whichever tab is on screen.
 */

function maybeEvict(): void {
  if (state.scrollOffset !== 0) return; // reading history: don't pull the rug
  // While the shell pane is on screen the render cache holds the pane's
  // synthetic entries, not the conversation: its ranges say nothing about
  // which session entries scrolled away.
  if (state.jobView !== null) return;
  const cache = transcriptCache;
  if (!cache) return;
  const { lines, ranges } = cache.full;
  if (lines.length <= TRANSCRIPT_WINDOW_LINES || ranges.length < 2) return;
  const target = lines.length - TRANSCRIPT_WINDOW_LINES;
  let idx = ranges.length - 1;
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i].start >= target) {
      idx = i;
      break;
    }
  }
  const cut = Math.min(ranges[idx].entryIndex, state.evictFloor);
  if (cut <= 0) return;
  state.entries = state.entries.slice(cut);
  state.pagedBase += cut;
  lastTranscriptLength = Math.max(0, lastTranscriptLength - ranges[idx].start);
  bumpTranscript();
}

/**
 * Page older history back into memory from the append-only entry log.
 * Returns the number of lines added above the current window.
 */
function loadOlderEntries(): number {
  if (state.pagedBase <= 0) return 0;
  const log = readSessionEntries(state.session.id);
  const to = Math.min(state.pagedBase, log.length);
  if (to <= 0) {
    state.pagedBase = 0;
    return 0;
  }
  const c = cols();
  let from = to;
  let addedLines = 0;
  const batch: Entry[] = [];
  while (from > 0 && addedLines < PAGING_BATCH_LINES) {
    const entry = log[from - 1];
    if (!entry) break;
    batch.unshift(entry);
    addedLines += renderTranscriptDetailed([entry], c, config).lines.length;
    from -= 1;
  }
  if (!batch.length) {
    state.pagedBase = 0;
    return 0;
  }
  state.entries = batch.concat(state.entries);
  state.pagedBase = from;
  lastTranscriptLength += addedLines;
  bumpTranscript();
  return addedLines;
}

/** Scroll up by `delta` lines, paging older history in when memory runs out. */
function scrollUp(delta: number): void {
  const max = maxScrollOffset();
  // The shell pane holds its own (short) content: no session history to page.
  if (state.jobView !== null) {
    state.scrollOffset = Math.min(max, state.scrollOffset + delta);
    drawNow();
    return;
  }
  if (state.scrollOffset + delta > max && state.pagedBase > 0) {
    const added = loadOlderEntries();
    if (added > 0) {
      state.scrollOffset = Math.min(maxScrollOffset(), max + delta);
      drawNow();
      return;
    }
  }
  state.scrollOffset = Math.min(max, state.scrollOffset + delta);
  drawNow();
}

function transcriptForScreen(
  c: number,
  r: number,
): { lines: string[]; area: number; render: TranscriptRender } {
  const popupHeight = state.filePopup
    ? filePopupHeight(state.filePopup, c, r)
    : suggestionPopupHeight(state.suggestions, c, r);
  const inputBox = state.confirm
    ? renderInputBox(
        `? ${state.confirm.prompt} ${state.confirm.enterYes ? "[n/Y]" : "[y/N]"} `,
        `? ${state.confirm.prompt} ${state.confirm.enterYes ? "[n/Y]" : "[y/N]"} `.length,
        c,
        r,
        "",
      )
    : renderInputBox(state.input, state.cursor, c, r);
  const area = Math.max(0, r - 2 - popupHeight - inputBox.lines.length);
  const render = getTranscriptRender(c, area);
  return { lines: render.lines, area, render };
}

function maxScrollOffset(): number {
  const { lines, area } = transcriptForScreen(cols(), rows());
  return Math.max(0, lines.length - area);
}

// --- graphics protocol probe -----------------------------------------------------
// Startup asks the terminal three questions at once: do you speak kitty
// (ESC[?u), do you speak sixel (DA1 answers ";4"), and how big is a cell in
// pixels (16t). Reply bytes are swallowed; anything else the user typed ends
// the probe and replays as keys, so early input is never delayed.
let graphicsProbe: { res: ProbeResult; buf: string; timer: ReturnType<typeof setTimeout> } | null = null;
let graphicsForced: ImageMode | null = null;
// True while the kitty keyboard protocol's disambiguate flag is pushed:
// modified keys (Shift+Enter!) then arrive as distinct CSI-u sequences
// instead of bare characters. Set by finishGraphicsProbe only on terminals
// that answered the ?u query; popped again in cleanup.
let kittyKeysOn = false;

function applyGraphicsMode(next: ImageMode): void {
  if (next !== imageMode()) {
    setImageMode(next);
    bumpTranscript(); // cached half-block thumbnail lines are now wrong
  }
}

function startGraphicsProbe(): void {
  const forced = (process.env.CUCODE_IMAGE_PROTOCOL ?? "").trim().toLowerCase();
  if (forced === "blocks" || forced === "kitty" || forced === "sixel") {
    graphicsForced = forced;
    applyGraphicsMode(forced);
    if (forced === "blocks") return;
  }
  if (!useAltScreen || !rawMode) return;
  const timer = setTimeout(() => finishGraphicsProbe(), 600);
  timer.unref?.();
  graphicsProbe = { res: createProbeResult(), buf: "", timer };
  process.stdout.write(`${KITTY_QUERY}${DA1_QUERY}${CELL_SIZE_QUERY}`);
}

function finishGraphicsProbe(): void {
  if (!graphicsProbe) return;
  clearTimeout(graphicsProbe.timer);
  const { res, buf } = graphicsProbe;
  graphicsProbe = null;
  if (res.cellW > 0 && res.cellH > 0) setCellPixels(res.cellW, res.cellH);
  if (!graphicsForced) applyGraphicsMode(decideMode(res));
  // The ?u query doubles as the kitty *keyboard* protocol probe: a terminal
  // that answers it can report modified keys distinctly. Push the
  // disambiguate flag so Shift+Enter arrives as CSI 13;2u instead of the
  // same bare CR as plain Enter — without it there is no way to tell the
  // two apart, and the input box can insert its newline as documented.
  if (res.kitty && rawMode && !kittyKeysOn) {
    process.stdout.write("\x1b[>?1u");
    kittyKeysOn = true;
  }
  actionCall("graphics", {
    mode: imageMode(),
    forced: graphicsForced,
    kitty: res.kitty,
    sixel: res.sixel,
    cell: res.cellW > 0 ? `${res.cellW}x${res.cellH}` : null,
  });
  if (buf) for (const key of decodeKeys(buf)) handleKey(key);
  drawNow();
}

/** Pixel budget for previews: cells times the active protocol's px-per-cell. */
function thumbBudget(): { w: number; h: number } {
  const s = previewScale();
  // IMAGE_THUMB_H is a pixel budget (2px per cell row in blocks mode), so
  // height scales from cell rows: IMAGE_THUMB_H / 2.
  return { w: IMAGE_THUMB_W * s.w, h: (IMAGE_THUMB_H / 2) * s.h };
}

function popupBudget(): { pw: number; ph: number } {
  const s = previewScale();
  return {
    pw: Math.max(40, (cols() - 10) * s.w),
    ph: Math.max(40, (rows() - 10) * s.h),
  };
}


/** Send decoded pixels to the terminal once and remember where to place them. */
function graphicsTransmit(key: string, data: PixelData | null): void {
  if (!data || imageMode() === "blocks" || placementFor(key)) return;
  try {
    if (imageMode() === "kitty") {
      const p = kittyRecord(key, data.w, data.h);
      process.stdout.write(kittyTransmitFrames(p.id, data.rgba).join(""));
    } else {
      sixelRecord(key, data);
    }
  } catch {
    // stdout closed mid-quit: the placement stays recorded, nothing retries.
  }
}

function drawNow(): void {
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }

  const c = cols();
  const r = rows();

  // Kick off decodes for image previews that are not cached yet: thumbnails
  // in the transcript (covers fresh reads and resumed sessions) and the open
  // popup at its current pixel budget. Each resolve redraws; imageKnown
  // prevents retry storms, including for files that failed to decode. In
  // kitty mode a cached decode is not enough: the pixels must also be
  // transmitted to the terminal once (graphicsTransmit records the placement).
  for (const entry of state.entries) {
    if (!entry.imagePath) continue;
    const { w, h } = thumbBudget();
    const key = decodeKey(entry.imagePath, w, h);
    if (imageKnown(entry.imagePath, w, h)) {
      if (imageMode() !== "blocks" && !placementFor(key)) {
        graphicsTransmit(key, peekImage(entry.imagePath, w, h));
      }
      continue;
    }
    void loadImage(entry.imagePath, w, h).then((data) => {
      graphicsTransmit(key, data);
      bumpTranscript();
      drawNow();
    });
  }
  if (state.imagePopup) {
    const { pw, ph } = popupBudget();
    const crop = state.imagePopup.crop;
    const key = decodeKey(state.imagePopup.path, pw, ph, crop);
    if (imageKnown(state.imagePopup.path, pw, ph, crop)) {
      if (imageMode() !== "blocks" && !placementFor(key)) {
        graphicsTransmit(key, peekImage(state.imagePopup.path, pw, ph, crop));
      }
    } else {
      void loadImage(state.imagePopup.path, pw, ph, crop).then((data) => {
        graphicsTransmit(key, data);
        drawNow();
      });
    }
  }

  const screenTranscript = transcriptForScreen(c, r);
  const transcript = screenTranscript.lines;
  const transcriptLength = transcript.length;
  if (state.scrollOffset > 0 && transcriptLength > lastTranscriptLength) {
    state.scrollOffset += transcriptLength - lastTranscriptLength;
  }
  lastTranscriptLength = transcriptLength;
  // What the transcript area actually shows this frame: the shell pane's
  // synthetic entries when a subtask tab is open, the conversation otherwise.
  const pane = jobViewEntries(state);

  const screen = renderScreen({
    cols: c,
    rows: r,
    config,
    entries: pane ? pane.entries : state.entries,
    input: state.input,
    cursor: state.cursor,
    menu: state.menu,
    speed: state.speed,
    usedTokens: state.tokensUsed,
    speedMode,
    speedLive: state.speedLive,
    speedSession: state.speedSession,
    shellPick,
    overwrite: state.overwrite,
    cursorBlinkOn,
    streaming: state.streaming,
    activeJobs: runningShellJobCount(),
    jobs: [...shellJobs.values()]
      .filter((entry) => entry.owner === state)
      .map(({ job }) => ({
        id: job.id,
        command: job.command,
        tail: job.tail,
        // startedAt 0: still queued behind the parallel-task cap. The
        // strip shows "queued" instead of an elapsed time.
        queued: job.startedAt === 0 && !job.done,
        elapsedS: job.startedAt
          ? Math.max(0, Math.round(((job.endedAt || Date.now()) - job.startedAt) / 1000))
          : 0,
        done: job.done,
      })),
    scrollOffset: state.scrollOffset,
    queueCount: state.queue.length,
    queued: state.queue.length ? state.queue.join("\n") : null,
    confirm: state.confirm?.prompt ?? null,
    filePopup: state.filePopup,
    suggestions: state.filePopup ? null : state.suggestions,
    transcript: screenTranscript.render,
    statusNote,
    imagePopup: state.imagePopup,
    tabs: headerTabs(),
    tabScroll,
    sessionPopup: state.sessionPopup,
    undoPopup: state.undoPopup,
    memoryPopup: state.memoryPopup,
    promptEdit: state.promptEdit,
  });

  clickRegions = screen.clickRegions;
  scrollbarInfo = screen.scrollbar;
  screenLines = screen.lines;
  const lines = selection
    ? applySelection(screenLines, selection, c)
    : screenLines;

  // One frame, one write: the row updates below end with the cursor parked
  // on the last repainted row (often the status line), and the cursor
  // reposition must ride in the SAME flush — a separate write lets the
  // terminal paint a frame with the cursor blinking on the status bar.
  const pending: string[] = [];

  if (imageMode() === "kitty") {
    // Images float above the cells, so every frame clears and repaints them:
    // row diffs would strand placements when the transcript scrolls. Kitty
    // expands its markers inline.
    const chunks = [KITTY_DELETE_VIEWPORT, "\x1b[H\x1b[2J"];
    for (let i = 0; i < lines.length; i += 1) {
      chunks.push(rowUpdate(i + 1, expandKittyMarkers(lines[i])));
    }
    pending.push(...chunks);
    lastLines = lines;
    lastRows = r;
    lastCols = c;
  } else if (imageMode() === "sixel") {
    // Sixel paints after the frame text so printed spaces can never
    // overwrite the image. Unlike kitty this can run incrementally: a row
    // update only erases the image where it intersects a placement, so
    // keystrokes that touch other rows leave the picture alone (no
    // flicker). The image is repainted only when a covered row changed or
    // a new placement appeared.
    const sixelJobs: { row: number; id: number }[] = [];
    const stripped = lines.map((l, i) => collectSixelMarkers(l, i + 1, sixelJobs));
    const chunks: string[] = [];
    const paint = (job: { row: number; id: number }) => {
      const p = sixelData(job.id);
      if (!p) return;
      for (let b = 0; b < p.bands.length; b += 1) {
        chunks.push(`\x1b[${job.row + b * p.bandRows};2H${p.bands[b]}`);
      }
    };
    if (lastRows !== r || lastCols !== c || lastLines.length !== lines.length) {
      chunks.push("\x1b[H\x1b[2J");
      for (let i = 0; i < lines.length; i += 1) chunks.push(rowUpdate(i + 1, stripped[i]));
      for (const job of sixelJobs) paint(job);
    } else {
      const changed: number[] = [];
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i] !== lastLines[i]) changed.push(i);
      }
      if (changed.length) {
        for (const i of changed) chunks.push(rowUpdate(i + 1, stripped[i]));
        const lastIds = new Set(lastSixelJobs.map((j) => j.id));
        for (const job of sixelJobs) {
          const p = sixelData(job.id);
          if (!p) continue;
          const covered = changed.some((i) => i >= job.row - 1 && i < job.row - 1 + p.rows);
          if (covered || !lastIds.has(job.id)) paint(job);
        }
      }
    }
    if (chunks.length) pending.push(...chunks);
    lastLines = lines;
    lastRows = r;
    lastCols = c;
    lastSixelJobs = sixelJobs;
  } else if (lastRows !== r || lastCols !== c || lastLines.length !== lines.length) {
    const chunks = ["\x1b[H\x1b[2J"];
    for (let i = 0; i < lines.length; i += 1) chunks.push(rowUpdate(i + 1, lines[i]));
    pending.push(...chunks);
    lastLines = lines;
    lastRows = r;
    lastCols = c;
  } else {
    const chunks: string[] = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i] !== lastLines[i]) {
        chunks.push(rowUpdate(i + 1, lines[i]));
        lastLines[i] = lines[i];
      }
    }
    if (chunks.length) pending.push(...chunks);
  }

  // Terminal cursor shape: a bright white blinking block for normal
  // (insert) typing. In overwrite mode the input box draws its own ▒
  // checkerboard block, so the real cursor hides; popups that steal the
  // cursor bring it back.
  const inputFocused =
    !state.menu &&
    !state.sessionPopup &&
    !state.undoPopup &&
    !state.memoryPopup &&
    !state.confirm &&
    !state.imagePopup &&
    !shellPick;
  const wantCursor = state.overwrite && inputFocused ? "ovr" : "ins";
  if (wantCursor !== lastCursorStyle) {
    lastCursorStyle = wantCursor;
    pending.push(
      wantCursor === "ovr"
        ? "\x1b[?25l"
        : "\x1b[?25h\x1b[1 q\x1b]12;#FFFFFF\x07",
    );
  }
  pending.push(`\x1b[${screen.cursorRow};${screen.cursorCol}H`);
  // Single flush: the cursor lands on the input row in the same frame the
  // status row was last repainted, so it never flickers there.
  if (pending.length) process.stdout.write(pending.join(""));
  maybeEvict();
}

/**
 * Redraw changed screen lines. Typing usually only changes the input line,
 * so the transcript, header, and status row stay untouched.
 */
function drawInputOnly(): void {
  drawNow();
}

function requestRender(): void {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    drawNow();
  }, 20);
}

/**
 * The tok/s readout in the status bar is computed off-thread: `speedworker.ts`
 * receives token samples while the model streams and posts back throttled speed
 * values. The main thread only stores the number and schedules a redraw, so a
 * burst of stream chunks never stalls the UI on the arithmetic. The session
 * average is the exception: the main thread owns the session totals (it folds
 * each finished request in with the provider's exact timings), so it computes
 * that one figure itself with `sessionAverage`.
 */
let speedWorker: Worker | null = null;
let speedWorkerBroken = false;
// The tab whose turn is currently feeding the speed worker; samples land on
// it even after the user switches tabs.
let speedTarget: AppState | null = null;
// The tab that owned the most recent turn. The worker's closing update is
// processed on a later tick than the turn's `finally` block, by which time
// speedTarget is already cleared, so the final numbers land here instead.
let lastSpeedTarget: AppState | null = null;

function startSpeedWorker(): void {
  if (speedWorker || speedWorkerBroken) return;
  try {
    const worker = new Worker(new URL("./speedworker.ts", import.meta.url));
    worker.on("message", (update: { speed: number; realtime: number; final: boolean }) => {
      // Final values still apply after the turn ends: the worker's closing
      // update is processed after the turn's `finally` block cleared
      // speedTarget, so it lands on the tab that owned the turn. Interim
      // updates only apply while that turn is still streaming.
      const target = update.final ? speedTarget ?? lastSpeedTarget : speedTarget;
      if (!target || (!target.streaming && !update.final)) return;
      // The provider's own decode rate beats our estimate-based one.
      if (!target.speedFromEngine) target.speed = update.speed;
      target.speedLive = update.realtime;
      if (target === state) requestRender();
    });
    worker.on("error", () => {
      speedWorkerBroken = true;
      if (speedWorker === worker) speedWorker = null;
      worker.terminate().catch(() => {});
    });
    worker.on("exit", () => {
      if (speedWorker === worker) speedWorker = null;
    });
    const maybeUnref = worker as unknown as { unref?: () => void };
    if (typeof maybeUnref.unref === "function") maybeUnref.unref();
    speedWorker = worker;
  } catch {
    speedWorkerBroken = true;
  }
}

/** Ask the worker to flush its last sample and exit; terminate is the backstop. */
function stopSpeedWorker(): void {
  const worker = speedWorker;
  speedWorker = null;
  if (!worker) return;
  try {
    worker.postMessage({ stop: true });
  } catch {
    worker.terminate().catch(() => {});
    return;
  }
  const guard = setTimeout(() => worker.terminate().catch(() => {}), 500);
  const maybeUnref = guard as unknown as { unref?: () => void };
  if (typeof maybeUnref.unref === "function") maybeUnref.unref();
}

/**
 * Push a speed sample to the worker (per-request + live figures) and refresh
 * the session average on this thread. `tokens` defaults to the request's
 * running estimate; the final sample passes the provider's exact count.
 */
function postSpeedSample(final: boolean, st: AppState = state, tokens: number = st.outputTokens): void {
  if (st.firstTokenAt === null) return;
  const elapsedMs = performance.now() - st.firstTokenAt;

  if (speedWorker) {
    try {
      speedWorker.postMessage({ tokens, elapsedMs, seq: st.stepIndex, final });
    } catch {
      speedWorkerBroken = true;
      stopSpeedWorker();
    }
  }

  // The session average is main-thread math: only this thread owns the
  // session totals (and folds the provider's exact timings into them), so
  // the worker's per-request numbers can never clobber it. One division per
  // sample is negligible; the redraw stays throttled by requestRender.
  st.speedSession = sessionAverage(st.genTokensTotal, st.inferMsTotal, tokens, elapsedMs);

  if (speedWorker) return;

  const computed = tokens / Math.max(0.05, elapsedMs / 1000);
  st.speed = computed;
  st.speedLive = computed;
  if (!final) requestRender();
}

/**
 * Fold the finished provider request into the session speed totals, so the
 * status bar's avg readout is a statistic over the whole session instead of
 * the last request: every generated token over the total time the model
 * spent generating. The engine's own numbers win when it reports them (exact
 * decode time); otherwise the measured first-token-to-last-token window and
 * our token estimate are used. Requests that only streamed a tool call never
 * fire onContent, so the stream's first delta is the fallback window start.
 * Tool rounds, prefill and idle time stay out of the denominator on purpose.
 */
function foldRequestSpeed(
  st: AppState,
  tokens: number,
  timings?: ProviderTimings,
  firstDeltaAt?: number,
): void {
  if (st.speedCommitted || tokens <= 0) return;
  const windowStart = st.firstTokenAt ?? firstDeltaAt ?? null;
  const decodeMs =
    timings?.predictedMs && timings.predictedMs > 0
      ? timings.predictedMs
      : windowStart !== null
        ? performance.now() - windowStart
        : 0;
  if (decodeMs <= 0) return;
  st.speedCommitted = true;
  st.genTokensTotal += tokens;
  st.inferMsTotal += decodeMs;
  st.speedSession = sessionAverage(st.genTokensTotal, st.inferMsTotal, 0, 0);
}

function info(text: string): void {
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
function chatNote(text: string, st: AppState = state): void {
  addEntry({ kind: "info", text }, st);
  drawNow();
}

// Release-update state for the About panel: checked once at startup, then
// refreshed whenever the menu opens while a check is not already running.
let updateCheck: { status: "checking" | "current" | "newer" | "none" | "failed" } = {
  status: "checking",
};
let updateLatest = "";

function updateText(): string {
  switch (updateCheck.status) {
    case "checking":
      return "checking GitHub…";
    case "current":
      return `up to date (v${updateLatest || appVersion()})`;
    case "newer":
      return `NEW v${updateLatest} (you have v${appVersion()})`;
    case "none":
      return "no releases published yet";
    case "failed":
      return "check failed (offline?)";
  }
}

/**
 * Ask the provider what context window the model was actually loaded with
 * and adopt it as maxContext. Silent when the server does not expose it
 * (remote APIs, offline): the configured value stays as-is.
 */
function startContextDetection(): void {
  const probedUrl = config.providerUrl;
  void detectContextSize(probedUrl).then((size) => {
    // The URL may have moved on while the probe was in flight.
    if (!size || config.providerUrl !== probedUrl) return;
    if (size === config.maxContext) return;
    config.maxContext = size;
    saveConfig(config);
    state.tokensUsed = estimateContextTokens(state.messages);
    // A menu left open shows the detected number instead of the old one.
    const field = state.menu?.groups
      .flatMap((g) => g.fields)
      .find((f) => f.key === "maxContext");
    if (field) field.value = String(size);
    info(`Context size detected from provider: ${size} tokens.`);
    drawNow();
  });
  startModelDetection();
}

/**
 * Ask the provider which model it actually serves and adopt that id, so a
 * fresh install points straight at the loaded model instead of the
 * baked-in default name. Only the untouched default (or an empty model)
 * is replaced: a model picked by hand stays until the user changes it.
 */
function startModelDetection(force = false): Promise<string | null> {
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
// Live connections to external MCP tool servers, keyed by config name.
// Global (not per-tab): the server list lives in config.json, and every
// tab's turns draw from the same tool pool.

const mcpConns = new Map<string, McpConnection>();

/** One OpenAI-style tool entry as sent to the provider. */
type ToolDefinition = {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
};

/** Tool definitions contributed by every connected MCP server. */
function mcpToolDefs(): ToolDefinition[] {
  return [...mcpConns.values()].flatMap((c) => mcpToolDefinitions(c));
}

/** The full tool list for a request: built-ins plus whatever MCP offers. */
function allToolDefinitions(): ToolDefinition[] {
  return [...TOOL_DEFINITIONS, ...mcpToolDefs()];
}

/** One-line status for /mcp and the menu hint. */
function mcpStatusLine(entry: McpServerConfig): string {
  const conn = mcpConns.get(entry.name);
  const status = conn ? conn.status : entry.enabled ? "idle" : "off";
  const err = conn?.status === "failed" && conn.error ? ` — ${conn.error}` : "";
  const tools = conn ? `, ${conn.tools.length} tool(s)` : "";
  return `${entry.name}  ${entry.enabled ? "on" : "off"}  ${entry.transport}  ${mcpEndpoint(entry)}  ${status}${err}${tools}`;
}

/** Rows for the config menu's MCP tab: one switch per connection. */
function mcpMenuFields(): MenuField[] {
  const fields: MenuField[] = config.mcpServers.map((entry) => {
    const conn = mcpConns.get(entry.name);
    const status = conn ? conn.status : entry.enabled ? "idle" : "off";
    const err = conn?.status === "failed" && conn.error ? `: ${conn.error}` : "";
    return {
      key: "mcpState" as const,
      label: entry.name,
      value: entry.enabled ? "on" : "off",
      cycle: ["on", "off"],
      hint: `${entry.transport} · ${mcpEndpoint(entry)} · ${status}${err}. Space toggles this connection on/off (Enter saves); /mcp add and /mcp remove manage the list, /mcp reconnect retries a failed one.`,
    };
  });
  if (!fields.length) {
    fields.push({
      key: "mcpState",
      label: "Servers",
      value: "none",
      readonly: true,
      hint: "No MCP connections configured. Add one with /mcp add <name> stdio <command> [args...] or /mcp add <name> http <url>; a connected server contributes its tools to the model automatically.",
    });
  }
  return fields;
}

/** Drop a connection (kill a stdio server, fail pending calls). */
function closeMcpOne(name: string): void {
  const conn = mcpConns.get(name);
  if (!conn) return;
  mcpConns.delete(name);
  closeMcpConnection(conn);
}

/**
 * Connect one enabled server in the background: a placeholder lands in the
 * map immediately (status connecting) so the menu and /mcp show it, and the
 * handshake result redraws when it lands.
 */
function connectMcpOne(entry: McpServerConfig): void {
  closeMcpOne(entry.name);
  mcpConns.set(entry.name, {
    config: entry,
    status: "connecting",
    error: "",
    tools: [],
    nextId: 0,
    pending: new Map(),
  });
  void connectMcpServer(entry).then((conn) => {
    // The entry may have been removed or re-added while connecting.
    if (mcpConns.get(entry.name)?.config !== entry) {
      closeMcpConnection(conn);
      return;
    }
    mcpConns.set(entry.name, conn);
    if (conn.status === "connected") {
      info(`MCP "${entry.name}" connected: ${conn.tools.length} tool(s).`);
    } else {
      info(`MCP "${entry.name}" failed: ${conn.error}`);
    }
    drawNow();
  });
}

/** Connect every enabled server at startup (fire-and-forget). */
function connectMcpAll(): void {
  for (const entry of config.mcpServers) {
    if (entry.enabled) connectMcpOne(entry);
  }
}

function startUpdateCheck(): void {
  updateCheck = { status: "checking" };
  void fetchLatestRelease().then((result) => {
    if (result.status === "none") {
      // Reachable but nothing published: a fact, not a failure.
      updateCheck = { status: "none" };
    } else if (result.status === "error") {
      updateCheck = { status: "failed" };
    } else {
      updateLatest = result.tag.replace(/^v/, "");
      updateCheck = { status: isNewer(updateLatest, appVersion()) ? "newer" : "current" };
    }
    // A menu left open while the answer arrives shows it right away.
    const about = state.menu?.groups.find((g) => g.name === "About");
    const field = about?.fields.find((f) => f.label === "Updates");
    if (field) field.value = updateText();
    if (state.menu) drawNow();
  });
}

/**
 * Rows for the config menu's Skills tab: the master switch, the two scan
 * folders, and one state-cycling row per discovered skill (the label carries
 * the skill name; saveMenu reads it back from there). Discovery reads only
 * each file's frontmatter head — skill bodies stay on disk until the skill
 * tool loads one.
 */
function skillMenuFields(): MenuField[] {
  const roots = skillRoots(process.cwd());
  const fields: MenuField[] = [
    {
      key: "skillsEnabled",
      label: "Skills index",
      value: config.skillsEnabled ? "on" : "off",
      cycle: ["on", "off"],
      hint: "on: a compact index of installed skills (name + one-line description only) rides in the system prompt, so the model can pull a skill's full body on demand with the skill tool. Skill bodies are never read at session start.",
    },
    {
      key: "skillsDir",
      label: "Skills home",
      value: roots.global,
      readonly: true,
      hint: "Global skills: drop a folder holding a SKILL.md here (frontmatter with name: and description:, body = the instructions) to offer it in every workspace.",
    },
    {
      key: "skillsDir",
      label: "Skills ws",
      value: roots.workspace,
      readonly: true,
      hint: "Workspace skills: same layout, this project only; a workspace skill overrides a global skill with the same name.",
    },
  ];
  const skills = discoverSkills(config, process.cwd(), roots);
  if (!skills.length) {
    fields.push({
      key: "skillsDir",
      label: "Skills found",
      value: "0",
      readonly: true,
      hint: "No skills installed: create <name>/SKILL.md under either folder above (or a flat <name>.md), then reopen this menu.",
    });
  }
  for (const skill of skills) {
    fields.push({
      key: "skillState",
      label: skill.name,
      value: skill.state,
      cycle: [...SKILL_STATES],
      hint: `${skill.description} (${skill.source} skill). Space or a click cycles the state: enabled — listed as available, the model loads it with the skill tool when a task matches; dormant — idle, loaded only when the user asks for it by name; disabled — listed for awareness, the skill tool refuses it.`,
    });
  }
  return fields;
}

/** What each debug channel captures; drives the per-channel toggle rows. */
const DEBUG_CHANNEL_HINTS: Record<DebugChannel, string> = {
  api: "Provider protocol: every request and response with token usage, model mismatch and adopt events, argument sanitizing.",
  stream: "Stream health: time to first content, reasoning and tool-call tokens, repetition and thinking-cap watchdog trips, auto-retries.",
  tool: "Tool traffic: every tool call with its arguments, result sizes, cancellations.",
  compaction: "Context compaction: trigger points, summary request and result, skips, fallbacks, manual compact runs.",
  queue: "Message queue: prompts queued mid-turn, their injection into context, drops and recovery.",
  turn: "Turn lifecycle: turn starts, aborts, errors, partial answers kept or discarded after an interrupt.",
  config: "Config changes: settings written to disk, including debug toggles and model-profile applications.",
  memory: "Memory subsystem: remember and recall tool calls, edits to stored records.",
  session: "Session lifecycle: auto-titling and session-level notices.",
};

function openMenu(): void {
  if (updateCheck.status === "failed") startUpdateCheck();
  state.menu = {
    open: true,
    groups: [
      {
        name: "Connection",
        fields: [
          {
            key: "providerUrl",
            label: "Provider URL",
            value: config.providerUrl,
            hint: "Base URL of the OpenAI-compatible server, usually ending in /v1. Works with local llama.cpp, Ollama or LM Studio as well as hosted APIs. Changing it re-probes the provider for its context size.",
          },
          {
            key: "apiKey",
            label: "API key",
            value: config.apiKey,
            hint: "Bearer token sent with every request. Leave empty for local servers that need no key; required by most hosted providers.",
          },
          {
            key: "model",
            label: "Model",
            value: config.model,
            hint: "Model id requested from the provider. It must be a model the server actually has loaded (the /models command lists them).",
          },
        ],
      },
      {
        name: "Context",
        fields: [
          {
            key: "maxContext",
            label: "Max context",
            value: String(config.maxContext),
            numeric: { min: 1024, max: 10_000_000, step: 1024 },
            hint: "Token budget of the model's context window. Normally detected from the provider automatically at startup and whenever the URL changes; set it by hand only when detection finds nothing.",
          },
          {
            key: "systemPrompt",
            label: "System prompt",
            value: config.systemPrompt,
            hint: "The instructions every session starts with (/system). Space or a click opens an edit window with the whole text selected, ready to copy/paste; Enter there applies it back to this row, Enter in the menu saves. Memory is appended on top.",
          },
          {
            key: "reasoningInContext",
            label: "Reasoning ctx",
            value: config.reasoningInContext ? "include" : "exclude",
            cycle: ["include", "exclude"],
            hint: "include: keep the model's reasoning blocks in the conversation so later turns see its own thinking. exclude: strip them — saves tokens, the default.",
          },
          {
            key: "shellMode",
            label: "Shell mode",
            value: config.shellMode,
            cycle: ["auto", "confirm"],
            hint: "auto: commands run without asking (risky ones still get a confirm prompt). confirm: every shell command needs your approval first.",
          },
          {
            key: "shell",
            label: "Shell",
            value: config.shell,
            cycle: ["bash", "pwsh"],
            hint: "Which shell the shell tool runs commands in: bash (Git Bash) or pwsh (PowerShell). Space or a click switches; the wheel moves the selection.",
          },
          {
            key: "ambiguousWide",
            label: "Wide ambiguous",
            value: config.ambiguousWide ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: draw ambiguous-width characters (emoji, some CJK) two cells wide. Turn it on if the transcript looks misaligned in your font.",
          },
          {
            key: "diffMode",
            label: "Diff layout",
            value: config.diffMode,
            cycle: ["merged", "side-by-side"],
            hint: "How write/edit results draw the file diff: merged = one unified column with red '- ' removals and green '+ ' additions. side-by-side = old text in a left column, new text in a right one. Saving it re-draws the whole transcript, past diffs included.",
          },
          {
            key: "mouseCapture",
            label: "Mouse capture",
            value: config.mouseCapture ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: cucode handles clicks, tabs and the wheel. off: your terminal keeps the mouse so native text selection and copy work, but cucode stops reacting to clicks.",
          },
          {
            key: "wheelScrollLines",
            label: "Wheel scroll",
            value: String(config.wheelScrollLines),
            numeric: { min: 1, max: 20 },
            hint: "Transcript lines one wheel notch scrolls, up or down (1-20). With this row selected the wheel itself sets the value.",
          },
          {
            key: "userNick",
            label: "User label",
            value: config.userNick,
            hint: "Your display name in the transcript (/nick). Empty keeps the default \"user\"; the label is drawn in a fixed 8-cell column, so long names clip.",
          },
          {
            key: "imageVision",
            label: "Image vision",
            value: config.imageVision ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: reading an image attaches the picture itself to the result so the model analyses its content with its vision tower (needs a multimodal model). off: text-only summary of dimensions and colors.",
          },
          {
            key: "visionLowRes",
            label: "Vision low-res",
            value: config.visionLowRes ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on (faster): the first attach is a small low-res overview, and the model pulls high-res crops of points of interest itself (read_file crop argument). off: every attach goes out at full detail resolution.",
          },
          {
            key: "visionOverviewPx",
            label: "Overview px",
            value: String(config.visionOverviewPx),
            numeric: { min: 128, max: 1536, step: 64 },
            hint: "Long-side pixels of the low-res overview attach when 'Vision low-res' is on (128-1536, default 512). Smaller = faster encode and fewer vision tokens; the model can still pull full-detail crops. The wheel scrolls this row.",
          },
          {
            key: "visionPrompt",
            label: "Vision prompt",
            value: config.visionPrompt,
            hint: "Custom instruction sent with every attached image, replacing the built-in overview/crop wording (/visionprompt). Empty = built-in. Applies to the next image read, no restart needed.",
          },
        ],
      },
      {
        name: "Compaction",
        fields: [
          {
            key: "compactTriggerPercent",
            label: "Compact trigger",
            value: String(config.compactTriggerPercent),
            numeric: { min: 1, max: 100 },
            hint:
              "Floor for when compaction summarizes older turns away. Small windows fire " +
              "exactly at this percent; large windows ride the log-grace curve toward the " +
              "real edge and this value only acts as a minimum (1-100).",
          },
          {
            key: "compactKeepTokens",
            label: "Compact keep",
            value: String(config.compactKeepTokens),
            numeric: { min: 256, max: 1_000_000, step: 256 },
            hint: "How many tokens of the newest conversation are kept verbatim when a compaction runs. Everything older becomes the summary.",
          },
          {
            key: "compactInstructions",
            label: "Compact instr",
            value: config.compactInstructions,
            hint: "Guidance for the summarizer: what the compacted recap must preserve (task direction, decisions, paths, commands, facts).",
          },
          {
            key: "compactShowSummary",
            label: "Show summary",
            value: config.compactShowSummary ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: after a compaction the generated summary itself lands in the chat as a collapsible box, so you can audit what the model now remembers. The model receives the summary either way; off shows only the token-count notice.",
          },
        ],
      },
      {
        name: "Memory",
        fields: [
          {
            key: "memoryEnabled",
            label: "Memory inject",
            value: config.memoryEnabled ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: cross-session memories (facts, preferences, decisions) are injected into the system prompt so the agent remembers between runs.",
          },
          {
            key: "memoryMaxChars",
            label: "Memory chars",
            value: String(config.memoryMaxChars),
            numeric: { min: 0, max: 100_000, step: 100 },
            hint: "Character budget for the injected memory block. Oldest unpinned memories are dropped first when it overflows.",
          },
          {
            key: "memoryManage",
            label: "Records",
            value: "manage…",
            action: "memory",
            hint: "Open the memory manager: browse, view, create, edit and delete the records that get injected into the prompt. Space or a click opens it; Esc returns here.",
          },
        ],
      },
      {
        name: "Skills",
        fields: skillMenuFields(),
      },
      {
        name: "MCP",
        fields: mcpMenuFields(),
      },
      {
        name: "Debug",
        fields: [
          {
            key: "debugEnabled",
            label: "Debug log",
            value: config.debugEnabled ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: append protocol events to ~/.cucode/debug.log for troubleshooting provider, stream and tool behavior.",
          },
          ...DEBUG_CHANNELS.map((channel): MenuField => ({
            key: "debugChannelState",
            label: channel,
            value: config.debugChannels.includes(channel) ? "on" : "off",
            cycle: ["on", "off"],
            hint: `${DEBUG_CHANNEL_HINTS[channel]} Space or a click toggles; events land in the log only while the debug log above is on.`,
          })),
        ],
      },
      {
        name: "Agent",
        fields: [
          {
            key: "maxSteps",
            label: "Max steps",
            value: config.maxSteps > 0 ? String(config.maxSteps) : "unlimited",
            numeric: {
              min: 1,
              max: 200,
              unlimited: config.maxSteps > 0 ? config.maxSteps : DEFAULT_MAX_STEPS,
            },
            hint: "Hard cap on tool-call rounds per prompt. A turn stops with a notice when it is reached, so a stuck loop cannot run forever. Space toggles 'unlimited' (no cap); typing a number sets the limit again.",
          },
          {
            key: "maxToolCalls",
            label: "Max tool calls",
            value: config.maxToolCalls > 0 ? String(config.maxToolCalls) : "unlimited",
            numeric: {
              min: 1,
              max: 200,
              unlimited: config.maxToolCalls > 0 ? config.maxToolCalls : DEFAULT_MAX_TOOL_CALLS,
            },
            hint: "Cap on individual tool calls inside one assistant step (parallel calls count separately from steps). Space toggles 'unlimited' (no cap); typing a number sets the limit again.",
          },
          {
            key: "maxRepeatedCalls",
            label: "Max repeat",
            value: String(config.maxRepeatedCalls),
            numeric: { min: 1, max: 50 },
            hint: "How many identical consecutive tool calls are tolerated before the agent is nudged to change approach instead of spinning.",
          },
          {
            key: "contextReserve",
            label: "Ctx reserve",
            value: String(config.contextReserve),
            numeric: { min: 0, max: 1_000_000, step: 256 },
            hint: "Tokens kept free for the model's reply. Compaction and request trimming respect this margin so a request never overflows the window.",
          },
          {
            key: "maxToolOutputChars",
            label: "Tool chars",
            value: String(config.maxToolOutputChars),
            numeric: { min: 100, max: 100_000, step: 100 },
            hint: "Tool output longer than this is truncated in the transcript, keeping huge command dumps from eating the context window.",
          },
          {
            key: "maxRetries",
            label: "API retries",
            value: String(config.maxRetries),
            numeric: { min: 0, max: 10 },
            hint: "Automatic retries when a provider request fails (dropped connection, 5xx). 0 disables retrying.",
          },
          {
            key: "temperature",
            label: "Temperature",
            value: String(config.temperature),
            hint: "Sampling temperature sent to the provider. DeepSeek V4.1 Flash's card recommends 1.0; low temperatures push quantized MoE models into repetition loops.",
          },
          {
            key: "topP",
            label: "Top-p",
            value: String(config.topP),
            hint: "Nucleus sampling sent as top_p (0 = omit from the request). The V4.1 card recommends 1.0.",
          },
          {
            key: "repeatPenalty",
            label: "Repeat penalty",
            value: String(config.repeatPenalty),
            hint: "repeat_penalty forwarded to the provider (0 = omit). 1.05-1.15 helps low-bit quants escape verbatim loops; the watchdog also raises it on a retry.",
          },
          {
            key: "maxReasoningChars",
            label: "Thinking cap",
            value: String(config.maxReasoningChars),
            numeric: { min: 0, max: 200_000, step: 1_000 },
            hint: "Stop a response whose thinking passes this many characters (0 = no cap) and retry once with a nudge. Quantized models degrade in long reasoning first.",
          },
          {
            key: "reasoningContextChars",
            label: "Thinking in ctx",
            value: String(config.reasoningContextChars),
            numeric: { min: 0, max: 200_000, step: 1_000 },
            hint: "Re-inject at most this many characters of thinking into later turns, head + tail (0 = full thinking). Keeps rambling from becoming permanent context.",
          },
          {
            key: "showReasoning",
            label: "Show thinking",
            value: config.showReasoning ? "show" : "hide",
            cycle: ["show", "hide"],
            hint: "show: the model's thinking appears as collapsible blocks in the transcript. hide: only the answer is shown.",
          },
          {
            key: "allowOutsideWorkspace",
            label: "Outside ws",
            value: config.allowOutsideWorkspace ? "on" : "off",
            cycle: ["on", "off"],
            hint: "on: file tools may read and write paths outside the workspace folder. off: they stay confined to it (each outside access still asks).",
          },
        ],
      },
      {
        name: "About",
        fields: [
          {
            key: "about",
            label: "Version",
            value: appVersion(),
            readonly: true,
            hint: "The installed cucode version, read from package.json.",
          },
          {
            key: "about",
            label: "Build",
            value: buildInfo(),
            readonly: true,
            hint: "Git commit (and date) the running source was checked out at, so bug reports can name the exact build.",
          },
          {
            key: "about",
            label: "GitHub",
            value: GITHUB_URL,
            readonly: true,
            hint: "Project page: source, issues and releases live there.",
          },
          {
            key: "about",
            label: "Updates",
            value: updateText(),
            readonly: true,
            hint: "Latest release on GitHub, checked once at startup. 'no releases published yet' is a fact about the repo, not a connection problem.",
          },
        ],
      },
    ],
    groupIndex: 0,
    index: 0,
    notice: "",
  };
  drawNow();
}

function currentField(): MenuField | undefined {
  const menu = state.menu;
  if (!menu) return undefined;
  const group = menu.groups[menu.groupIndex];
  return group?.fields[menu.index];
}

/** Advance a switch field to its next choice (wraps around). */
function cycleMenuField(field: MenuField): void {
  if (!field.cycle?.length) return;
  const at = field.cycle.indexOf(field.value);
  field.value = field.cycle[(at + 1) % field.cycle.length];
}

/** Wheel-adjust a numeric field by `dir` steps, clamped to its range. */
function bumpMenuField(field: MenuField, dir: number): void {
  const num = field.numeric;
  if (!num) return;
  const step = num.step ?? 1;
  const cur = Number(field.value);
  const base = Number.isFinite(cur) ? cur : num.min;
  const next = Math.min(num.max, Math.max(num.min, base + dir * step));
  field.value = String(next);
}

// ---------------------------------------------------------------- prompt editor

/**
 * Open the system-prompt edit window over the config menu. The whole text
 * starts selected, so the window opens ready to copy (Ctrl-C / right-click)
 * or to be replaced by a paste.
 */
function openPromptEditor(): void {
  const field = state.menu?.groups
    .flatMap((g) => g.fields)
    .find((f) => f.key === "systemPrompt");
  if (!field) return;
  state.promptEdit = {
    text: field.value,
    caret: field.value.length,
    anchor: 0,
    scroll: 0,
  };
  drawNow();
}

/** The selected span, or null when only the caret is set. */
function promptSelection(ed: PromptEditorState): { start: number; end: number } | null {
  if (ed.anchor === null || ed.anchor === ed.caret) return null;
  return {
    start: Math.min(ed.anchor, ed.caret),
    end: Math.max(ed.anchor, ed.caret),
  };
}

/** Wrapped rows of the editor's text, at the width the box renders at. */
function editorLines(ed: PromptEditorState): PromptLine[] {
  const { textWidth } = promptEditorLayout(cols(), rows());
  return wrapPromptLines(ed.text, textWidth);
}

/**
 * Text offset nearest screen cell (x, y) inside the editor's text area,
 * or null when the point falls outside it. Mirrors how renderScreen stacks
 * the box: header row, `top` blanks, then the box (border first), so the
 * first text row sits at screen row 3 + top (1-based).
 */
function editorOffsetAt(ed: PromptEditorState, x: number, y: number): number | null {
  const { left, top, textWidth, textRows } = promptEditorLayout(cols(), rows());
  const firstText = 3 + top;
  if (y < firstText || y >= firstText + textRows) return null;
  const lines = editorLines(ed);
  const li = Math.min(ed.scroll + (y - firstText), lines.length - 1);
  const line = lines[li];
  if (!line) return ed.text.length;
  const col = Math.max(0, x - (left + 3));
  return Math.min(line.end, line.start + col);
}

/** Write the editor's text back to the menu row and close the window. */
function applyPromptEditor(): void {
  const ed = state.promptEdit;
  if (!ed) return;
  const field = state.menu?.groups
    .flatMap((g) => g.fields)
    .find((f) => f.key === "systemPrompt");
  if (field) field.value = ed.text;
  state.promptEdit = null;
  info("System prompt applied to the menu row. Enter there saves it.");
  drawNow();
}

function handlePromptKey(key: Key): void {
  const ed = state.promptEdit;
  if (!ed) return;
  if (key.kind === "esc") {
    state.promptEdit = null;
    info("Prompt editor closed; the menu keeps the old text.");
    drawNow();
    return;
  }
  if (key.kind === "enter" || key.kind === "ctrl-s") {
    applyPromptEditor();
    return;
  }
  if (key.kind === "ctrl-c") {
    const sel = promptSelection(ed);
    const text = sel ? ed.text.slice(sel.start, sel.end) : ed.text;
    void copyToClipboard(text);
    setStatusNote(`Copied ${text.length} characters`);
    return;
  }
  if (key.kind === "ctrl-a") {
    ed.anchor = 0;
    ed.caret = ed.text.length;
    drawNow();
    return;
  }
  const lines = editorLines(ed);
  const lineOf = (offset: number): number => {
    for (let i = 0; i < lines.length; i += 1) {
      if (offset >= lines[i].start && offset <= lines[i].end) return i;
    }
    return Math.max(0, lines.length - 1);
  };
  const sel = promptSelection(ed);
  const replaceSel = (): boolean => {
    if (!sel) return false;
    ed.text = ed.text.slice(0, sel.start) + ed.text.slice(sel.end);
    ed.caret = sel.start;
    ed.anchor = null;
    return true;
  };
  const collapse = (toStart: boolean): boolean => {
    if (!sel) return false;
    ed.caret = toStart ? sel.start : sel.end;
    ed.anchor = null;
    return true;
  };
  switch (key.kind) {
    case "char":
      replaceSel();
      ed.text = ed.text.slice(0, ed.caret) + key.ch + ed.text.slice(ed.caret);
      ed.caret += key.ch.length;
      break;
    case "paste": {
      replaceSel();
      const pasted = key.text.replace(/\r\n?/g, "\n");
      ed.text = ed.text.slice(0, ed.caret) + pasted + ed.text.slice(ed.caret);
      ed.caret += pasted.length;
      break;
    }
    case "backspace":
      if (!replaceSel() && ed.caret > 0) {
        ed.text = ed.text.slice(0, ed.caret - 1) + ed.text.slice(ed.caret);
        ed.caret -= 1;
      }
      break;
    case "delete":
      if (!replaceSel() && ed.caret < ed.text.length) {
        ed.text = ed.text.slice(0, ed.caret + 1) + ed.text.slice(ed.caret + 1);
      }
      break;
    case "left":
      if (!collapse(true)) ed.caret = Math.max(0, ed.caret - 1);
      break;
    case "right":
      if (!collapse(false)) ed.caret = Math.min(ed.text.length, ed.caret + 1);
      break;
    case "home":
      ed.caret = lines[lineOf(ed.caret)].start;
      ed.anchor = null;
      break;
    case "end":
      ed.caret = lines[lineOf(ed.caret)].end;
      ed.anchor = null;
      break;
    case "ctrl-home":
      ed.caret = 0;
      ed.anchor = null;
      break;
    case "ctrl-end":
      ed.caret = ed.text.length;
      ed.anchor = null;
      break;
    case "up":
    case "down": {
      const li = lineOf(ed.caret);
      const ni = Math.max(0, Math.min(lines.length - 1, li + (key.kind === "up" ? -1 : 1)));
      if (ni !== li) {
        const col = ed.caret - lines[li].start;
        ed.caret = Math.min(lines[ni].end, lines[ni].start + col);
        ed.anchor = null;
      }
      break;
    }
    case "pageup":
    case "pagedown": {
      const { textRows } = promptEditorLayout(cols(), rows());
      const li = lineOf(ed.caret);
      const ni = Math.max(
        0,
        Math.min(lines.length - 1, li + (key.kind === "pagedown" ? textRows : -textRows)),
      );
      ed.caret = Math.min(lines[ni].end, lines[ni].start);
      ed.anchor = null;
      break;
    }
    default:
      return;
  }
  drawNow();
}

/** True while a prompt-editor drag is extending the selection. */
let promptSelDragged = false;

function handlePromptMouse(key: {
  button: number;
  x: number;
  y: number;
  press: boolean;
  motion: boolean;
}): void {
  const ed = state.promptEdit;
  if (!ed) return;
  if (key.button === 64 || key.button === 65) {
    const lines = editorLines(ed);
    const { textRows } = promptEditorLayout(cols(), rows());
    const maxScroll = Math.max(0, lines.length - textRows);
    ed.scroll = Math.max(0, Math.min(maxScroll, ed.scroll + (key.button === 64 ? -3 : 3)));
    drawNow();
    return;
  }
  if (key.button === 2) {
    if (key.press) {
      const sel = promptSelection(ed);
      const text = sel ? ed.text.slice(sel.start, sel.end) : ed.text;
      if (text.trim()) {
        void copyToClipboard(text);
        setStatusNote(`Copied ${text.length} characters`);
      }
    }
    return;
  }
  if (key.button !== 0) return;
  const offset = editorOffsetAt(ed, key.x, key.y);
  if (offset === null) return;
  if (key.press) {
    if (key.motion) {
      promptSelDragged = true;
      ed.caret = offset;
    } else {
      promptSelDragged = false;
      ed.anchor = offset;
      ed.caret = offset;
    }
    drawNow();
  } else if (!key.motion) {
    // Release: a plain click leaves just the caret; a drag keeps the bar.
    if (!promptSelDragged) ed.anchor = null;
    promptSelDragged = false;
    drawNow();
  }
}

// ---------------------------------------------------------------- memory manager

function openMemoryManager(): void {
  state.memoryPopup = {
    mode: "list",
    records: listMemories(),
    index: 0,
    notice: "",
    editId: null,
    editKind: "note",
    editTitle: "",
    editContent: "",
    editTags: "",
    editPinned: false,
    editField: 2,
  };
  drawNow();
}

function closeMemoryManager(): void {
  state.memoryPopup = null;
  drawNow();
}

/** Reload the record snapshot after a mutation and clamp the selection. */
function memoryRefresh(mm: MemoryManagerState, focusId?: number): void {
  mm.records = listMemories();
  if (focusId !== undefined) {
    const at = mm.records.findIndex((r) => r.id === focusId);
    if (at >= 0) mm.index = at;
  }
  if (mm.index >= mm.records.length) mm.index = Math.max(0, mm.records.length - 1);
}

function memoryStartEdit(mm: MemoryManagerState, rec: MemoryRow | null): void {
  mm.editId = rec ? rec.id : null;
  mm.editKind = rec?.kind ?? "note";
  mm.editTitle = rec?.title ?? "";
  mm.editContent = rec?.content ?? "";
  mm.editTags = rec?.tags ?? "";
  mm.editPinned = rec ? rec.pinned === 1 : false;
  mm.editField = rec ? 1 : 2; // new records focus the (required) content
  mm.mode = "edit";
  mm.notice = "";
  drawNow();
}

function memorySaveEdit(mm: MemoryManagerState): void {
  const content = mm.editContent.trim();
  if (!content) {
    mm.notice = "Content is required — Tab to the content field.";
    drawNow();
    return;
  }
  try {
    let savedId: number;
    if (mm.editId === null) {
      const rec = addMemory({
        content,
        kind: mm.editKind,
        title: mm.editTitle.trim(),
        tags: mm.editTags,
        pin: mm.editPinned,
      });
      savedId = rec.id;
      mm.notice = `Created #${savedId}.`;
      // New records stay out of the frozen prompt block; they land at the
      // end of the chat instead.
      memorySavedThisSession(state, rec);
    } else {
      updateMemory(mm.editId, {
        kind: mm.editKind,
        title: mm.editTitle.trim(),
        content,
        tags: mm.editTags,
        pinned: mm.editPinned ? 1 : 0,
      });
      savedId = mm.editId;
      mm.notice = `Updated #${savedId}.`;
    }
    mm.mode = "list";
    memoryRefresh(mm, savedId);
    // The injected block changed; the next request must see it.
    applySystemPrompt();
  } catch (err) {
    mm.notice = err instanceof Error ? err.message : String(err);
  }
  drawNow();
}

function memoryDelete(mm: MemoryManagerState): void {
  const rec = mm.records[mm.index];
  if (!rec) return;
  deleteMemory(rec.id);
  mm.notice = `Deleted #${rec.id}.`;
  mm.mode = "list";
  memoryRefresh(mm);
  applySystemPrompt();
  drawNow();
}

function memoryPin(mm: MemoryManagerState): void {
  const rec = mm.records[mm.index];
  if (!rec) return;
  setPinned(rec.id, rec.pinned !== 1);
  mm.notice = rec.pinned === 1 ? `Unpinned #${rec.id}.` : `Pinned #${rec.id}.`;
  memoryRefresh(mm, rec.id);
  applySystemPrompt();
  drawNow();
}

function runMemoryAction(action: "new" | "edit" | "del" | "pin" | "close"): void {
  const mm = state.memoryPopup;
  if (!mm) return;
  switch (action) {
    case "new":
      memoryStartEdit(mm, null);
      break;
    case "edit": {
      const rec = mm.records[mm.index];
      if (rec) memoryStartEdit(mm, rec);
      break;
    }
    case "del":
      memoryDelete(mm);
      break;
    case "pin":
      memoryPin(mm);
      break;
    case "close":
      if (mm.mode === "view") {
        mm.mode = "list";
        drawNow();
      } else {
        closeMemoryManager();
      }
      break;
  }
}

function handleMemoryKey(key: Key): void {
  const mm = state.memoryPopup;
  if (!mm) return;

  if (key.kind === "esc") {
    if (mm.mode === "edit") {
      mm.mode = "list";
      mm.notice = "Edits discarded.";
      drawNow();
    } else if (mm.mode === "view") {
      mm.mode = "list";
      drawNow();
    } else {
      closeMemoryManager();
    }
    return;
  }

  if (mm.mode === "edit") {
    if (key.kind === "tab") {
      mm.editField = (mm.editField + 1) % 4;
      mm.notice = "";
      drawNow();
      return;
    }
    if (key.kind === "enter" || key.kind === "shift-enter") {
      memorySaveEdit(mm);
      return;
    }
    if (key.kind === "left" || key.kind === "right") {
      const kinds: readonly string[] = MEMORY_KINDS;
      const at = Math.max(0, kinds.indexOf(mm.editKind));
      mm.editKind = kinds[(at + (key.kind === "right" ? 1 : kinds.length - 1)) % kinds.length];
      drawNow();
      return;
    }
    if (key.kind === "backspace") {
      if (mm.editField === 1) mm.editTitle = mm.editTitle.slice(0, -1);
      else if (mm.editField === 2) mm.editContent = mm.editContent.slice(0, -1);
      else if (mm.editField === 3) mm.editTags = mm.editTags.slice(0, -1);
      drawNow();
      return;
    }
    if (key.kind === "char") {
      if (mm.editField === 0) {
        // Kind row: p toggles the pin; typing does not edit it.
        if (key.ch === "p") {
          mm.editPinned = !mm.editPinned;
          drawNow();
        }
      } else if (mm.editField === 1) {
        mm.editTitle += key.ch;
        drawNow();
      } else if (mm.editField === 2) {
        mm.editContent += key.ch;
        drawNow();
      } else {
        mm.editTags += key.ch;
        drawNow();
      }
    }
    return;
  }

  // List and view modes.
  const n = mm.records.length;
  if (key.kind === "up" && n > 0) {
    mm.index = (mm.index - 1 + n) % n;
    mm.notice = "";
    drawNow();
    return;
  }
  if (key.kind === "down" && n > 0) {
    mm.index = (mm.index + 1) % n;
    mm.notice = "";
    drawNow();
    return;
  }
  if (key.kind === "enter") {
    if (mm.mode === "list" && mm.records[mm.index]) mm.mode = "view";
    else mm.mode = "list";
    drawNow();
    return;
  }
  if (key.kind !== "char") return;
  const ch = key.ch.toLowerCase();
  if (ch === "n") memoryStartEdit(mm, null);
  else if (ch === "e") {
    const rec = mm.records[mm.index];
    if (rec) memoryStartEdit(mm, rec);
  } else if (ch === "d") memoryDelete(mm);
  else if (ch === "p") memoryPin(mm);
}

function saveMenu(): void {
  const menu = state.menu;
  if (!menu) return;

  const allFields = menu.groups.flatMap((g) => g.fields);
  const get = (key: MenuField["key"]): string => {
    const field = allFields.find((f) => f.key === key);
    return field?.value ?? "";
  };

  const providerUrl = get("providerUrl").trim();
  const model = get("model").trim();
  const apiKey = get("apiKey");
  const maxContext = Number(get("maxContext").trim());
  const compactTrigger = Number(get("compactTriggerPercent").trim());
  const compactKeep = Number(get("compactKeepTokens").trim());
  const compactInstructions = get("compactInstructions").trim();

  if (!providerUrl) {
    menu.notice = "Provider URL is required.";
    drawNow();
    return;
  }
  if (!model) {
    menu.notice = "Model is required.";
    drawNow();
    return;
  }
  const reasoningValue = get("reasoningInContext").trim().toLowerCase();
  const shellModeValue = get("shellMode").trim().toLowerCase();

  if (!Number.isFinite(maxContext) || maxContext <= 0 || !Number.isInteger(maxContext)) {
    menu.notice = "Max context must be a positive integer.";
    drawNow();
    return;
  }
  if (reasoningValue !== "include" && reasoningValue !== "exclude") {
    menu.notice = "Reasoning ctx must be 'include' or 'exclude'.";
    drawNow();
    return;
  }
  if (shellModeValue !== "auto" && shellModeValue !== "confirm") {
    menu.notice = "Shell mode must be 'auto' or 'confirm'.";
    drawNow();
    return;
  }
  const shellValue = get("shell").trim().toLowerCase();
  if (shellValue !== "bash" && shellValue !== "pwsh") {
    menu.notice = "Shell must be 'bash' or 'pwsh'.";
    drawNow();
    return;
  }
  const systemPrompt = get("systemPrompt").trim();
  if (!systemPrompt) {
    menu.notice = "System prompt is required.";
    drawNow();
    return;
  }
  // Same normalization as /nick: single-spaced, empty means the default label.
  const userNick = get("userNick").replace(/\s+/g, " ").trim();
  if (!Number.isInteger(compactTrigger) || compactTrigger < 1 || compactTrigger > 100) {
    menu.notice = "Compact trigger must be an integer from 1 to 100.";
    drawNow();
    return;
  }
  if (!Number.isInteger(compactKeep) || compactKeep < 1) {
    menu.notice = "Compact keep must be a positive integer.";
    drawNow();
    return;
  }
  if (!compactInstructions) {
    menu.notice = "Compact instructions are required.";
    drawNow();
    return;
  }
  const showSummaryValue = get("compactShowSummary").trim().toLowerCase();
  if (showSummaryValue !== "on" && showSummaryValue !== "off") {
    menu.notice = "Show summary must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const memoryValue = get("memoryEnabled").trim().toLowerCase();
  const memoryMaxChars = Number(get("memoryMaxChars").trim());

  if (memoryValue !== "on" && memoryValue !== "off") {
    menu.notice = "Memory inject must be 'on' or 'off'.";
    drawNow();
    return;
  }
  if (!Number.isInteger(memoryMaxChars) || memoryMaxChars < 0) {
    menu.notice = "Memory chars must be a non-negative integer.";
    drawNow();
    return;
  }
  const debugValue = get("debugEnabled").trim().toLowerCase();
  const debugChannels: DebugChannel[] = [];
  for (const field of allFields) {
    if (field.key !== "debugChannelState") continue;
    const value = field.value.trim().toLowerCase();
    if (value !== "on" && value !== "off") {
      menu.notice = `Debug channel "${field.label}" must be on or off.`;
      drawNow();
      return;
    }
    if (value === "on") debugChannels.push(field.label as DebugChannel);
  }

  if (debugValue !== "on" && debugValue !== "off") {
    menu.notice = "Debug log must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const ambiguousValue = get("ambiguousWide").trim().toLowerCase();
  if (ambiguousValue !== "on" && ambiguousValue !== "off") {
    menu.notice = "Wide ambiguous must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const diffValue = get("diffMode").trim().toLowerCase();
  if (diffValue !== "merged" && diffValue !== "side-by-side") {
    menu.notice = "Diff layout must be 'merged' or 'side-by-side'.";
    drawNow();
    return;
  }
  const mouseValue = get("mouseCapture").trim().toLowerCase();
  if (mouseValue !== "on" && mouseValue !== "off") {
    menu.notice = "Mouse capture must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const visionValue = get("imageVision").trim().toLowerCase();
  if (visionValue !== "on" && visionValue !== "off") {
    menu.notice = "Image vision must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const lowresValue = get("visionLowRes").trim().toLowerCase();
  if (lowresValue !== "on" && lowresValue !== "off") {
    menu.notice = "Vision low-res must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const overviewPx = Number(get("visionOverviewPx").trim());
  if (!Number.isInteger(overviewPx) || overviewPx < 128 || overviewPx > 1536) {
    menu.notice = "Overview px must be an integer 128-1536.";
    drawNow();
    return;
  }
  const wheelValue = Number(get("wheelScrollLines").trim());
  if (!Number.isInteger(wheelValue) || wheelValue < 1 || wheelValue > 20) {
    menu.notice = "Wheel scroll must be an integer 1-20.";
    drawNow();
    return;
  }
  // Agent limits: positive integers (retries may also be 0). Max steps and
  // max tool calls additionally accept "unlimited" / 0 = no cap at all.
  const agentInts: [MenuField["key"], string, number, number, boolean?][] = [
    ["maxSteps", "Max steps", 1, Infinity, true],
    ["maxToolCalls", "Max tool calls", 1, Infinity, true],
    ["maxRepeatedCalls", "Max repeat", 1, Infinity],
    ["contextReserve", "Ctx reserve", 1, Infinity],
    ["maxToolOutputChars", "Tool chars", 1, Infinity],
    ["maxRetries", "API retries", 0, Infinity],
    ["maxReasoningChars", "Thinking cap", 0, Infinity],
    ["reasoningContextChars", "Thinking in ctx", 0, Infinity],
  ];
  const agentValues = new Map<MenuField["key"], number>();
  for (const [key, label, min, , unlimitedOk] of agentInts) {
    const raw = get(key).trim().toLowerCase();
    if (unlimitedOk && (raw === "unlimited" || raw === "0")) {
      agentValues.set(key, 0);
      continue;
    }
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min) {
      menu.notice = `${label} must be an integer >= ${min}${unlimitedOk ? " or 'unlimited'" : ""}.`;
      drawNow();
      return;
    }
    agentValues.set(key, n);
  }
  const temperatureValue = Number(get("temperature").trim());
  if (!Number.isFinite(temperatureValue) || temperatureValue < 0 || temperatureValue > 2) {
    menu.notice = "Temperature must be a number 0-2.";
    drawNow();
    return;
  }
  const topPValue = Number(get("topP").trim());
  if (!Number.isFinite(topPValue) || topPValue < 0 || topPValue > 1) {
    menu.notice = "Top-p must be a number 0-1 (0 = omit).";
    drawNow();
    return;
  }
  const repeatPenaltyValue = Number(get("repeatPenalty").trim());
  if (!Number.isFinite(repeatPenaltyValue) || repeatPenaltyValue < 0 || repeatPenaltyValue > 2) {
    menu.notice = "Repeat penalty must be a number 0-2 (0 = off).";
    drawNow();
    return;
  }
  const thinkValue = get("showReasoning").trim().toLowerCase();
  if (thinkValue !== "show" && thinkValue !== "hide") {
    menu.notice = "Show thinking must be 'show' or 'hide'.";
    drawNow();
    return;
  }
  const outsideValue = get("allowOutsideWorkspace").trim().toLowerCase();
  if (outsideValue !== "on" && outsideValue !== "off") {
    menu.notice = "Outside ws must be 'on' or 'off'.";
    drawNow();
    return;
  }
  const skillsValue = get("skillsEnabled").trim().toLowerCase();
  if (skillsValue !== "on" && skillsValue !== "off") {
    menu.notice = "Skills index must be 'on' or 'off'.";
    drawNow();
    return;
  }
  // Skill rows all share the skillState key; the label carries the skill
  // name. Rebuild the whole map from the menu so states of skills that were
  // deleted from disk fall out instead of lingering as orphans.
  const skillStates: Record<string, SkillState> = {};
  for (const field of allFields) {
    if (field.key !== "skillState") continue;
    const state = field.value.trim().toLowerCase();
    if (!(SKILL_STATES as readonly string[]).includes(state)) {
      menu.notice = `Skill "${field.label}" must be enabled, dormant or disabled.`;
      drawNow();
      return;
    }
    skillStates[field.label] = state as SkillState;
  }
  // MCP rows share the mcpState key; the label carries the connection name.
  // Space flips enabled; the connect/disconnect happens right after the
  // config is saved so the live map and the file agree.
  const mcpToggles = new Map<string, boolean>();
  for (const field of allFields) {
    if (field.key !== "mcpState" || field.readonly) continue;
    const value = field.value.trim().toLowerCase();
    if (value !== "on" && value !== "off") {
      menu.notice = `MCP "${field.label}" must be on or off.`;
      drawNow();
      return;
    }
    mcpToggles.set(field.label, value === "on");
  }

  const providerChanged = config.providerUrl !== providerUrl;
  config.providerUrl = providerUrl;
  config.model = model;
  config.apiKey = apiKey;
  config.maxContext = maxContext;
  config.reasoningInContext = reasoningValue === "include";
  config.shellMode = shellModeValue;
  config.shell = shellValue;
  config.systemPrompt = systemPrompt;
  config.userNick = userNick;
  config.compactTriggerPercent = compactTrigger;
  config.compactKeepTokens = compactKeep;
  config.compactInstructions = compactInstructions;
  config.compactShowSummary = showSummaryValue === "on";
  config.memoryEnabled = memoryValue === "on";
  config.memoryMaxChars = memoryMaxChars;
  config.debugEnabled = debugValue === "on";
  config.debugChannels = debugChannels;
  config.ambiguousWide = ambiguousValue === "on";
  config.diffMode = diffValue as DiffMode;
  config.mouseCapture = mouseValue === "on";
  config.imageVision = visionValue === "on";
  config.visionLowRes = lowresValue === "on";
  config.visionOverviewPx = overviewPx;
  config.visionPrompt = get("visionPrompt").trim();
  config.wheelScrollLines = wheelValue;
  config.maxSteps = agentValues.get("maxSteps")!;
  config.maxToolCalls = agentValues.get("maxToolCalls")!;
  config.maxRepeatedCalls = agentValues.get("maxRepeatedCalls")!;
  config.contextReserve = agentValues.get("contextReserve")!;
  config.maxToolOutputChars = agentValues.get("maxToolOutputChars")!;
  config.maxRetries = agentValues.get("maxRetries")!;
  config.maxReasoningChars = agentValues.get("maxReasoningChars")!;
  config.reasoningContextChars = agentValues.get("reasoningContextChars")!;
  config.temperature = Math.round(temperatureValue * 100) / 100;
  config.topP = Math.round(topPValue * 100) / 100;
  config.repeatPenalty = Math.round(repeatPenaltyValue * 100) / 100;
  config.showReasoning = thinkValue === "show";
  config.allowOutsideWorkspace = outsideValue === "on";
  config.skillsEnabled = skillsValue === "on";
  config.skillStates = skillStates;
  saveConfig(config);
  setAmbiguousWide(config.ambiguousWide);
  applyMouseCapture();
  applySystemPrompt(state, true);
  state.tokensUsed = estimateContextTokens(state.messages);

  state.menu = null;
  info(`Config saved to ${CONFIG_FILE}`);
  // A new provider may run a different context window: re-probe it.
  if (providerChanged) startContextDetection();
  // MCP switches: connect newly enabled servers, drop disabled ones.
  for (const entry of config.mcpServers) {
    const want = mcpToggles.get(entry.name);
    if (want === undefined || want === entry.enabled) continue;
    entry.enabled = want;
    if (want) connectMcpOne(entry);
    else closeMcpOne(entry.name);
  }
  if (mcpToggles.size) saveConfig(config);
}

function handleMenuKey(key: Key): void {
  const menu = state.menu;
  if (!menu) return;

  if (key.kind === "esc") {
    state.menu = null;
    info("Config menu closed. Changes discarded.");
    return;
  }

  if (key.kind === "ctrl-c") {
    if (state.streaming) state.abort?.abort();
    else quit(0);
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

  if (key.kind === "enter") {
    saveMenu();
    return;
  }

  if (key.kind === "left" || key.kind === "right") {
    const step = key.kind === "right" ? 1 : -1;
    menu.groupIndex = (menu.groupIndex + step + menu.groups.length) % menu.groups.length;
    const group = menu.groups[menu.groupIndex];
    menu.index = group && group.fields.length > 0 ? Math.min(menu.index, group.fields.length - 1) : 0;
    menu.notice = "";
    drawNow();
    return;
  }

  const groupFields = menu.groups[menu.groupIndex]?.fields ?? [];

  if (key.kind === "tab" || key.kind === "down") {
    if (groupFields.length) menu.index = (menu.index + 1) % groupFields.length;
    menu.notice = "";
    drawNow();
    return;
  }

  if (key.kind === "up") {
    if (groupFields.length) menu.index = (menu.index - 1 + groupFields.length) % groupFields.length;
    menu.notice = "";
    drawNow();
    return;
  }

  const field = currentField();
  if (!field) return;

  if (field.readonly) {
    menu.notice = "Read-only info.";
    drawNow();
    return;
  }

  // Button fields (the memory manager row): Space runs the action.
  if (field.action === "memory") {
    if (key.kind === "char" && key.ch === " ") openMemoryManager();
    else {
      menu.notice = "Space or click opens the memory manager.";
      drawNow();
    }
    return;
  }

  // Switch fields: Space (or a click on the row) cycles the choice; the
  // value is never free text, so other typing must not corrupt it.
  if (field.cycle) {
    if (key.kind === "char" && key.ch === " ") {
      cycleMenuField(field);
      menu.notice = "";
    } else {
      menu.notice = "Space or click switches this option.";
    }
    drawNow();
    return;
  }

  // The system prompt is a wall of text: its row opens the full edit window
  // (pre-selected for copy/paste) instead of editing inline in the row.
  if (field.key === "systemPrompt") {
    if (key.kind === "char" && key.ch === " ") openPromptEditor();
    else {
      menu.notice = "Space or click opens the prompt editor.";
      drawNow();
    }
    return;
  }

  // Unlimited-capable numeric fields (max steps / max tool calls): Space
  // toggles the number against the word "unlimited" (saved as 0 = no cap);
  // typing a digit switches back to a limit.
  if (field.numeric?.unlimited !== undefined && key.kind === "char" && key.ch === " ") {
    field.value =
      field.value.trim().toLowerCase() === "unlimited"
        ? String(field.numeric.unlimited)
        : "unlimited";
    menu.notice = "";
    drawNow();
    return;
  }

  if (key.kind === "backspace") {
    field.value = field.value.slice(0, -1);
    menu.notice = "";
    drawNow();
  } else if (key.kind === "char") {
    field.value += key.ch;
    menu.notice = "";
    drawNow();
  }
}



function cleanup(): void {
  if (cleaned) return;
  cleaned = true;

  // Retire this instance from the PID registry other windows consult.
  unregisterInstancePid();

  // Every open tab's conversation is persisted on exit, not just the active
  // one, and the folder's tab strip is recorded so the next start here reopens
  // exactly these sessions (see restoreTabLayout).
  for (const t of tabs) saveCurrentSession(t);
  saveTabLayout();

  const worker = speedWorker;
  speedWorker = null;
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
  if (kittyKeysOn) {
    process.stdout.write("\x1b[<1u");
    kittyKeysOn = false;
  }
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

function quit(code = 0): void {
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

function previousWordStart(text: string, cursor: number): number {
  let i = cursor;
  while (i > 0 && /\s/.test(text[i - 1])) i -= 1;
  while (i > 0 && !/\s/.test(text[i - 1])) i -= 1;
  return i;
}

function nextWordEnd(text: string, cursor: number): number {
  let i = cursor;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  while (i < text.length && !/\s/.test(text[i])) i += 1;
  return i;
}

/**
 * Cursor moves and deletions step by grapheme clusters (src/text.ts), so
 * emoji, ZWJ families, and accented characters are treated as one character
 * even though they span several UTF-16 code units.
 */

/**
 * Tab-completion for slash commands. Matches are sorted alphabetically and
 * consecutive Tab presses walk that list, wrapping at the end back to the
 * first entry (round trip). The cycle is remembered on the tab's state; it is
 * abandoned as soon as the input is edited, which we detect because the input
 * no longer equals the completion we last inserted.
 */
function completeSlashCommand(): void {
  if (!state.input.startsWith("/")) return;

  const typed = state.input.slice(1);
  if (typed.includes(" ")) return;

  const cycle = state.slashCycle;
  const resuming =
    cycle !== null &&
    cycle.matches.length > 0 &&
    state.input === `/${cycle.matches[cycle.index]}`;

  const matches = resuming
    ? cycle.matches
    : SLASH_COMMANDS.filter((name) => name.startsWith(typed)).sort();
  if (!matches.length) {
    state.slashCycle = null;
    info("No matching slash command.");
    return;
  }

  const index = resuming ? (cycle.index + 1) % matches.length : 0;
  state.slashCycle = { matches, index };
  state.input = `/${matches[index]}`;
  state.cursor = state.input.length;
  drawInputOnly();
}

function navigateHistory(direction: -1 | 1): void {
  if (state.history.length === 0) return;
  state.slashCycle = null; // history replaces the input: the cycle is over

  // Down from the newest history position returns to a blank new input.
  if (state.historyIndex === state.history.length && direction === 1) {
    state.input = "";
    state.cursor = 0;
    drawInputOnly();
    return;
  }

  const next = state.historyIndex + direction;
  if (next < 0 || next > state.history.length) return;

  state.historyIndex = next;

  if (next === state.history.length) {
    state.input = "";
    state.cursor = 0;
  } else {
    state.input = state.history[next];
    state.cursor = state.input.length;
  }

  drawInputOnly();
}

function handleMouse(key: {
  kind: "mouse";
  button: number;
  x: number;
  y: number;
  press: boolean;
  motion: boolean;
}): void {
  // The prompt editor is the topmost window: it owns every mouse event
  // except plain clicks on the header row (tab switching stays reachable).
  if (
    state.promptEdit &&
    !(key.button === 0 && !key.motion && key.y === 1)
  ) {
    handlePromptMouse(key);
    return;
  }

  // Drag motion with a held button extends the live selection.
  if (key.motion) {
    if (selecting && key.button === 0 && selection) {
      selection.head = { x: key.x, y: key.y };
      selectionDragged = true;
      drawNow();
    } else if (selecting && key.button === 2 && rmbAnchor) {
      selection = { anchor: rmbAnchor, head: { x: key.x, y: key.y } };
      selectionDragged = true;
      drawNow();
    }
    return;
  }

  if (!key.press) {
    // Release: a left drag leaves the selection standing (right-click
    // copies it); a plain left click runs the deferred action; a right
    // click copies the standing selection.
    if (selecting && (key.button === 0 || key.button === 2)) {
      const dragged = selectionDragged;
      selecting = false;
      selectionDragged = false;
      if (key.button === 0) {
        if (!dragged) {
          selection = null;
          const click = pendingClick;
          pendingClick = null;
          if (click) handleTranscriptClick(click.x, click.y);
        }
        // A left drag only selects: the highlight stands until the next
        // click, and the right button is what copies.
      } else {
        rmbAnchor = null;
        if (selection) copySelection();
      }
      drawNow();
    }
    return;
  }

  // Header tab strip (row 1): a session tab's body switches to it, a subtask
  // tab's body opens that job's output pane, the × closes a session tab or
  // kills a subtask.
  // Handled on press so header clicks never arm a text selection.
  if (key.y === 1 && key.button === 0) {
    const region = clickRegions.find(
      (candidate) =>
        candidate.start === 1 &&
        candidate.end === 1 &&
        candidate.xStart !== undefined &&
        key.x >= candidate.xStart &&
        (candidate.xEnd === undefined || key.x <= candidate.xEnd),
    );
    if (region) {
      if (region.headerAction === "config") {
        // The wordmark toggles the config menu; closing this way discards
        // unsaved edits, same as Esc. With the memory manager on top, the
        // wordmark closes the manager first.
        if (state.memoryPopup) {
          closeMemoryManager();
        } else if (state.menu) {
          state.menu = null;
          info("Config menu closed. Changes discarded.");
          drawNow();
        } else {
          openMenu();
        }
      } else if (region.headerAction === "new") {
        startNewSession();
      } else if (region.headerAction === "left" || region.headerAction === "right") {
        const step = region.headerAction === "left" ? -1 : 1;
        tabScroll = Math.min(Math.max(0, tabScroll + step), Math.max(0, tabs.length - 1));
        drawNow();
      } else if (region.tabClose) {
        if (region.jobId !== undefined) killShellJob(region.jobId);
        else if (region.tabIndex !== undefined) closeTab(region.tabIndex);
      } else if (region.tabIndex !== undefined) {
        // Clicking the session tab that owns an open shell pane closes the
        // pane (switchTab would early-return: that tab is already active).
        if (region.tabIndex === activeTab && state.jobView !== null) exitJobView();
        else switchTab(region.tabIndex);
      } else if (region.jobId !== undefined) {
        focusShellTab(region.jobId);
      } else if (region.ownerIndex !== undefined) {
        switchTab(region.ownerIndex);
      }
    }
    return;
  }

  // The memory manager owns the mouse while open: clicks pick records and
  // buttons, the wheel moves the list selection.
  if (state.memoryPopup) {
    const mm = state.memoryPopup;
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      if (mm.records.length) {
        const step = key.button === 64 ? -1 : 1;
        mm.index = (mm.index + step + mm.records.length) % mm.records.length;
        mm.notice = "";
        drawNow();
      }
      return;
    }
    if (key.button !== 0) return;
    const region = clickRegions.find(
      (candidate) =>
        key.y >= candidate.start &&
        key.y <= candidate.end &&
        (candidate.xStart === undefined ||
          (key.x >= candidate.xStart &&
            (candidate.xEnd === undefined || key.x <= candidate.xEnd))),
    );
    if (!region) return;
    if (region.memoryAction) {
      runMemoryAction(region.memoryAction);
      return;
    }
    if (region.memoryIndex !== undefined && mm.mode === "list") {
      // First click selects, a second click on the same row opens it.
      if (region.memoryIndex === mm.index) mm.mode = "view";
      else mm.index = region.memoryIndex;
      mm.notice = "";
      drawNow();
    }
    return;
  }

  // While the config popup is open the mouse drives it: clicks select tabs
  // and fields, the wheel moves the selection within the current submenu.
  if (state.menu) {
    const menu = state.menu;
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      const fields = menu.groups[menu.groupIndex]?.fields ?? [];
      const field = fields[menu.index];
      // On a numeric row the wheel scrolls the value itself up or down;
      // anywhere else it moves the selection.
      if (field?.numeric && !field.readonly) {
        bumpMenuField(field, key.button === 64 ? 1 : -1);
        menu.notice = "";
        drawNow();
        return;
      }
      if (fields.length) {
        const step = key.button === 64 ? -1 : 1;
        menu.index = (menu.index + step + fields.length) % fields.length;
        menu.notice = "";
        drawNow();
      }
      return;
    }
    if (key.button !== 0) return;

    const region = clickRegions.find(
      (candidate) =>
        key.y >= candidate.start &&
        key.y <= candidate.end &&
        (candidate.xStart === undefined ||
          (key.x >= candidate.xStart &&
            (candidate.xEnd === undefined || key.x <= candidate.xEnd))),
    );
    if (!region || region.menuGroup === undefined) return;

    if (region.menuField !== undefined && region.menuField >= 0) {
      menu.groupIndex = region.menuGroup;
      menu.index = region.menuField;
      // A click on a switch row flips it immediately (still needs Enter to
      // save, like every other edit).
      const clicked = menu.groups[region.menuGroup]?.fields[region.menuField];
      if (clicked?.cycle) cycleMenuField(clicked);
      else if (clicked?.action === "memory") openMemoryManager();
      else if (clicked?.key === "systemPrompt") openPromptEditor();
    } else {
      if (menu.groupIndex === region.menuGroup) return;
      menu.groupIndex = region.menuGroup;
      menu.index = 0;
    }
    menu.notice = "";
    drawNow();
    return;
  }

  // While the resume picker is open the mouse drives it: clicks resume the
  // row under the cursor, the wheel moves the selection.
  if (state.undoPopup) {
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      moveUndoPopup(key.button === 64 ? -1 : 1);
      return;
    }
    if (key.button !== 0) return;
    const region = clickRegions.find(
      (candidate) =>
        candidate.undoIndex !== undefined &&
        key.y >= candidate.start &&
        key.y <= candidate.end,
    );
    if (region && region.undoIndex !== undefined) {
      state.undoPopup.index = region.undoIndex;
      acceptUndoPopup();
    }
    return;
  }

  if (state.sessionPopup) {
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      moveSessionPopup(key.button === 64 ? -1 : 1);
      return;
    }
    if (key.button !== 0) return;
    const region = clickRegions.find(
      (candidate) =>
        candidate.sessionIndex !== undefined &&
        key.y >= candidate.start &&
        key.y <= candidate.end,
    );
    if (region && region.sessionIndex !== undefined) {
      state.sessionPopup.index = region.sessionIndex;
      acceptSessionPopup();
    }
    return;
  }

  // Standard xterm wheel events use button 64 (up) and 65 (down). Some
  // terminals report 66 for wheel down as well; button 3 is a release and
  // must not be treated as a wheel-down press.
  if (key.button === 64 || key.button === 65 || key.button === 66) {
    if (shellPick) {
      shellPick.index = (shellPick.index + 1) % 2;
      drawNow();
      return;
    }
    selection = null;
    const step = Math.min(20, Math.max(1, Math.floor(config.wheelScrollLines) || 3));
    if (key.button === 64) {
      scrollUp(step);
    } else {
      state.scrollOffset = Math.max(0, state.scrollOffset - step);
      drawNow();
    }
    return;
  }

  // Right press arms a right-drag selection; a plain right click (release
  // without motion) re-copies the standing selection.
  if (key.button === 2) {
    selecting = true;
    selectionDragged = false;
    rmbAnchor = { x: key.x, y: key.y };
    return;
  }
  if (key.button !== 0) return;

  // Left click on the transcript scrollbar column jumps the view.
  const sb = scrollbarInfo;
  if (sb && key.x === sb.col && key.y >= sb.top && key.y < sb.top + sb.height) {
    const row = key.y - sb.top;
    const maxStart = Math.max(0, sb.total - sb.area);
    const newStart = Math.min(maxStart, Math.max(0, sb.start + (row - sb.thumbTop)));
    state.scrollOffset = Math.min(maxScrollOffset(), Math.max(0, sb.total - sb.area - newStart));
    selection = null;
    drawNow();
    return;
  }

  // A press on a suggestion row acts immediately; any other transcript press
  // arms a selection and defers the click action to the release.
  const region = clickRegions.find(
    (candidate) => key.y >= candidate.start && key.y <= candidate.end,
  );
  if (region && region.suggestionIndex !== undefined && state.suggestions) {
    state.suggestions.index = region.suggestionIndex;
    acceptSuggestion(region.suggestionIndex);
    return;
  }

  selecting = true;
  selectionDragged = false;
  selection = { anchor: { x: key.x, y: key.y }, head: { x: key.x, y: key.y } };
  pendingClick = { x: key.x, y: key.y };
}

/** Apply the picker's current/clicked choice and close it. */
function applyShellChoice(index: number): void {
  shellPick = null;
  const shell = index === 0 ? "bash" : "pwsh";
  if (config.shell !== shell) {
    config.shell = shell;
    saveConfig(config);
    info(`Tool shell set to ${shell}.`);
  }
  drawNow();
}

function handleShellPickKey(key: Key): void {
  if (!shellPick) return;
  if (key.kind === "esc") {
    shellPick = null;
    drawNow();
    return;
  }
  if (key.kind === "up" || key.kind === "down") {
    shellPick.index = (shellPick.index + 1) % 2;
    drawNow();
    return;
  }
  if (key.kind === "enter") {
    applyShellChoice(shellPick.index);
    return;
  }
  if (key.kind === "char") {
    if (key.ch === "1") return applyShellChoice(0);
    if (key.ch === "2") return applyShellChoice(1);
    if (key.ch === "b" || key.ch === "B") return applyShellChoice(0);
    if (key.ch === "p" || key.ch === "P") return applyShellChoice(1);
  }
  drawNow();
}

/** The click action for a press that never turned into a selection drag. */
function handleTranscriptClick(x: number, y: number): void {
  // While an image preview is expanded, any click closes it.
  if (state.imagePopup) {
    state.imagePopup = null;
    drawNow();
    return;
  }

  const region = clickRegions.find(
    (candidate) =>
      y >= candidate.start &&
      y <= candidate.end &&
      (candidate.xStart === undefined ||
        (x >= candidate.xStart &&
          (candidate.xEnd === undefined || x <= candidate.xEnd))),
  );
  if (!region) {
    // A click outside an open picker dismisses it; a click in the shell
    // output pane closes the pane and shows the conversation again.
    if (state.jobView !== null) {
      exitJobView();
      return;
    }
    if (shellPick) {
      shellPick = null;
      drawNow();
    }
    return;
  }

  // The job strip's chip sweeps every finished subtask of this tab at once.
  if (region.jobClear) {
    clearCompletedJobs();
    return;
  }

  // The shell segment on the status row opens (or dismisses) the picker.
  if (region.shellPick) {
    shellPick = shellPick ? null : { index: config.shell === "bash" ? 0 : 1 };
    drawNow();
    return;
  }
  if (region.shellPickOption !== undefined) {
    applyShellChoice(region.shellPickOption);
    return;
  }
  if (shellPick) {
    // Any other click while the picker is open just dismisses it.
    shellPick = null;
    drawNow();
    return;
  }

  // The tok/s readout is a button: click to flip between the session
  // average and the recent-window live speed.
  if (region.speedToggle) {
    speedMode = speedMode === "avg" ? "live" : "avg";
    info(speedMode === "live" ? "Speed readout: live (last 2s window)." : "Speed readout: average (whole session).");
    drawNow();
    return;
  }

  if (region.suggestionIndex !== undefined && state.suggestions) {
    state.suggestions.index = region.suggestionIndex;
    acceptSuggestion(region.suggestionIndex);
    return;
  }

  // The pane's own rows stand in for the conversation: a click on one closes
  // the pane rather than toggling session entries that are not on screen.
  if (state.jobView !== null && region.entryIndex >= 0) {
    exitJobView();
    return;
  }

  const entry = state.entries[region.entryIndex];

  // Clicking an image thumbnail expands it over the chat.
  if (entry?.imagePath) {
    state.imagePopup = { path: entry.imagePath, crop: null, zoom: 1, cx: 0, cy: 0 };
    drawNow();
    return;
  }

  if (!entry?.fileRead) return;

  entry.collapsed = !(entry.collapsed ?? true);
  bumpTranscript();
  logAction("tool_output_toggle", {
    entryIndex: region.entryIndex,
    collapsed: entry.collapsed,
  });
  drawNow();
}

function copySelection(): void {
  const sel = selection;
  if (!sel) return;
  const text = extractSelectedText(screenLines, sel, cols());
  if (!text.trim()) {
    selection = null;
    return;
  }
  void copyToClipboard(text);
  logAction("selection_copied", { chars: text.length });
  setStatusNote(`Copied ${text.length} characters`);
  drawNow();
}

async function copyToClipboard(text: string): Promise<void> {
  if (process.platform === "win32") {
    try {
      const proc = Bun.spawn(["clip.exe"], {
        stdin: "pipe",
        stdout: "ignore",
        stderr: "ignore",
      });
      // clip.exe wants UTF-16LE (BOM) for Unicode and CRLF line endings.
      proc.stdin.write(
        Buffer.from(`\uFEFF${text.replace(/\r?\n/g, "\r\n")}`, "utf16le"),
      );
      proc.stdin.end();
      await proc.exited;
      return;
    } catch {
      // fall through to OSC 52
    }
  }
  const b64 = Buffer.from(text, "utf8").toString("base64");
  process.stdout.write(`\x1b]52;c;${b64}\x07`);
}

function handleKey(key: Key): void {
  // Mouse traffic (wheel, clicks, drag motion) must NOT disarm a pending ESC
  // interrupt: brushing the touchpad between the two ESC presses silently
  // reset the arm, so the second ESC only re-armed instead of aborting. Only
  // real keyboard input counts as "no longer consecutive".
  if (key.kind !== "esc" && key.kind !== "mouse") {
    state.escPending = false;
    if (escHintShown) {
      escHintShown = false;
      clearStatusNote();
    }
  }

  if (key.kind === "mouse") {
    handleMouse(key);
    return;
  }

  // Any keyboard activity drops the standing selection.
  if (selection) {
    selection = null;
    selecting = false;
    pendingClick = null;
    rmbAnchor = null;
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
      escHintShown = false;
      state.abort?.abort();
      info("Interrupting generation.");
    } else {
      state.escPending = true;
      escHintShown = true;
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

function submit(): void {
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

function recoverQueuedMessage(): void {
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

function parsePositiveInt(value: string): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** Clock for picker rows: turns that predate stamps show a blank column. */
function entryClockStamp(entry: Entry | undefined): string {
  return entry && typeof entry.t === "number" ? new Date(entry.t).toTimeString().slice(0, 8) : "";
}

/** Cut the live conversation back to an undo target and refill the box. */
function performUndo(target: UndoTarget, turns: number): void {
  const dropped = state.entries.length - target.entryIndex;
  state.entries = state.entries.slice(0, target.entryIndex);
  state.messages = state.messages.slice(0, target.messageIndex);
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
function openUndoPopup(): void {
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

function closeUndoPopup(): void {
  state.undoPopup = null;
  drawNow();
}

function moveUndoPopup(step: number): void {
  const popup = state.undoPopup;
  if (!popup || popup.items.length === 0) return;
  const n = popup.items.length;
  popup.index = (popup.index + step + n) % n;
  drawNow();
}

/** The history entry under the highlighted picker row. */
function pickedUndoTarget(): UndoTarget | null {
  const popup = state.undoPopup;
  if (!popup || popup.items.length === 0) return null;
  const turns = undoHistory(state.entries, state.messages);
  return turns[Math.min(popup.index, turns.length - 1)] ?? null;
}

/** Enter on a row: rewind THIS chat to that point and refill the box. */
function acceptUndoPopup(): void {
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
function forkUndoPopup(): void {
  const picked = pickedUndoTarget();
  state.undoPopup = null;
  if (!picked) {
    drawNow();
    return;
  }
  const fork = createState(`${stripControls(state.session.name)} (fork)`);
  fork.entries = state.entries.slice(0, picked.entryIndex);
  fork.messages = state.messages.slice(0, picked.messageIndex);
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

function parseNonNegativeInt(value: string): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

function handleSlash(line: string): void {
  const body = line.slice(1);
  const command = body.split(/\s+/)[0] ?? "";
  const rest = body.slice(command.length).trim();

  switch (command) {
    case "help":
      info(
        [
          "Commands:",
          "  /help              show this help",
          "  /quit, /exit       leave cucode",
          "  /clear             reset the conversation",
          "  /config            open the config menu (same as ESC)",
          "  /reload            reload config and settings from disk/environment",
          "  /model [name]      show the model, or set it; no arg also asks the provider which model it serves and adopts it",
          "  /profile [name]    list model profiles, or apply one by id ('none' clears)",
          "  /models            list the models the provider exposes",
          "  /mcp [add|remove|on|off|reconnect]  manage MCP tool-server connections",
          "  /url <url>         set the provider base URL",
          "  /key <key|clear>   set or clear the API key",
          "  /shell <bash|pwsh> set the tool shell",
          "  /maxctx <n>        set the maximum context size",
          "  /reasoning include|exclude  include or exclude reasoning in context",
          "  /think show|hide    show or hide reasoning in the transcript",
          "  /nick <name|reset>  label for your messages in the chat",
          "  /shellmode auto|confirm  shell confirmation mode",
          "  /maxsteps <n>      max assistant steps per turn",
          "  /maxtoolcalls <n>  max tool calls per turn",
          "  /maxrepeat <n>     max repeated identical tool calls",
          "  /reserve <n>       context reserve tokens",
          "  /toolchars <n>     max tool output characters",
          "  /outside strict|allow  allow or reject paths outside workspace",
          "  /retries <n>       provider retry count",
          "  /compact           compact the conversation now",
          "  /compactcfg [show|trigger <percent>|keep <tokens>|instr <text>]",
          "                    show or set compaction settings directly",
          "  /undo [n]        no n: pick a point to rewind to (f forks there); n: roll back n turns",
          "  /queue [recover|clear]  show, recover, or clear queued messages",
          "  /sessions           list saved sessions",
          "  /resume [id|name|last]  resume a session in a tab; no arg opens a picker, or launch: cucode --resume [id] / -r",
          "  /new [name]         open a new session tab (others stay open)",
          "  /save               save the current session",
          "  /session [show|name <name>|log [n]]  inspect, rename, or log current session",
          "  /actions [show|path|clear]  show, locate, or clear the action log",
          "  /memory [list|show|add|note|set|pin|unpin|del|search|stats|path|export|on|off|limit]",
          "                    cross-session memory (sqlite + generated MEMORY.md)",
          "  /debug [show|on|off|channels <list>|channel <name> on|off|clear]  debug channel logging",
          "  /guard             show guard settings",
          "  /system <text>     set the system prompt",
          "  /status            show current settings",
          "  /tools             list tools",
          "",
          "Use @path (or @\"path with spaces\") to attach a file to the prompt.",
          "@ opens a file-match popup; Up/Down choose, Enter inserts+sends, Tab inserts, Esc closes.",
          "Tab completes the current / command; repeated Tabs cycle the matches.",
          "Tabs: the header lists open sessions and shell subtasks (labelled by task); click a session tab to switch, click a subtask tab to read its output pane (Esc or a session tab closes it), click × to close (kills a running subtask).",
          "Backspace deletes left of the cursor; Delete deletes right of the cursor.",
          "Keys: ESC config · ESC ESC interrupt stream · Enter send/queue · Shift+Enter newline · ←/→ cursor · Ctrl+←/→ words · ↑/↓ history · PgUp/PgDn scroll · Home/End top/bottom · mouse wheel scroll · LMB drag selects, RMB copies (click or drag) · Ctrl-R recover queued · Ctrl-C interrupt/quit · Ctrl-D quit · next-steps popup: click / ↑↓ / Enter / Esc",
        ].join("\n"),
      );
      return;

    case "quit":
    case "exit":
      quit(0);
      return;

    case "clear":
      // A fresh conversation in the same tab: re-arm the memory snapshot so
      // the block reflects the store as of now, and forget the old chat's
      // end-of-session notices.
      state.memoryBlockIds = null;
      state.sessionMemoryIds = [];
      state.messages = [{ role: "system", content: systemPromptText(state) }];
      state.entries = [];
      state.pagedBase = 0;
      clearSessionEntries(state.session.id);
      bumpTranscript();
      state.tokensUsed = estimateContextTokens(state.messages);
      state.speed = null;
      state.speedLive = null;
      state.speedSession = null;
      state.genTokensTotal = 0;
      state.inferMsTotal = 0;
      state.scrollOffset = 0;
      state.queue = [];
      state.pendingShell = [];
      saveCurrentSession();
      logAction("session_clear", {
        id: state.session.id,
        name: state.session.name,
      });
      info("Conversation cleared.");
      return;

    case "undo": {
      // Roll the conversation back n prompt turns (default 1): transcript and
      // wire history rewind, the prompt lands back in the input box ready to
      // edit and resend, and the .entries log is trimmed to match so
      // scrollback cannot resurrect undone turns.
      if (state.compacting) {
        info("Cannot undo mid-compaction; wait for it to finish.");
        return;
      }
      if (state.streaming) {
        info("Cannot undo while the model is answering; press Esc first.");
        return;
      }
      const wanted = rest.trim() === "" ? 1 : parsePositiveInt(rest.trim()) ?? 0;
      if (rest.trim() !== "" && wanted < 1) {
        info("Usage: /undo [n], n a positive integer (default 1).");
        return;
      }
      const history = undoHistory(state.entries, state.messages);
      if (history.length === 0) {
        info("Nothing to undo: this conversation has no prompt turns.");
        return;
      }
      // A bare /undo opens the history picker: pick the point to cut at,
      // Enter rewinds this chat, f forks a branch there instead.
      if (rest.trim() === "") {
        openUndoPopup();
        return;
      }
      if (wanted > history.length) {
        info(`Cannot undo ${wanted} turns: this conversation has ${history.length}.`);
        return;
      }
      // pagedBase is untouched: the log and the window lost the same tail.
      performUndo(history[history.length - wanted], wanted);
      return;
    }

    case "config":
    case "menu":
      openMenu();
      return;

    case "reload": {
      config = loadConfig();
      setAmbiguousWide(config.ambiguousWide);
      applyMouseCapture();
      applySystemPrompt(state, true);
      state.tokensUsed = estimateContextTokens(state.messages);
      state.menu = null;
      state.filePopup = null;
      state.confirm = null;
      if (!state.streaming) state.speed = null;
      fileIndex = null;
      saveCurrentSession();
      logAction("config_reload", { configFile: CONFIG_FILE, source: "reload-command" });
      info("Reloaded config and settings from disk/environment. Session kept alive.");
      return;
    }

    case "model":
      if (!rest) {
        // No argument: ask the provider which model it actually serves and
        // adopt that id — the quick way onto a freshly loaded local model.
        info(`Current model: ${config.model}`);
        void startModelDetection(true).then((name) => {
          if (!name) info("Provider did not report a model; keeping the current one.");
        });
      } else {
        config.model = rest;
        const profile = profileForModel(rest);
        if (applyProfile(config, profile)) {
          applySystemPrompt(state, true);
          info(profile ? `Model profile "${profile.id}" applied.` : "Model profile cleared (no profile matches this model).");
        }
        saveConfig(config);
        info(`Model set to ${config.model}`);
      }
      return;

    case "profile": {
      if (!rest) {
        for (const line of listProfiles(config.modelProfileId)) info(line);
        const guess = profileForModel(config.model);
        info(`Active: ${config.modelProfileId || "none"}; current model matches ${guess ? `profile "${guess.id}"` : "no profile"}.`);
        return;
      }
      const next = rest.toLowerCase() === "none" ? null : profileById(rest);
      if (rest.toLowerCase() !== "none" && !next) {
        info(`No profile "${rest}". /profile lists the names.`);
        return;
      }
      if (applyProfile(config, next)) {
        saveConfig(config);
        applySystemPrompt(state, true);
        info(next ? `Model profile "${next.id}" applied: its knobs and prompt guidance are active.` : "Model profile cleared (knob values stay as they are).");
      }
      return;
    }

    case "models": {
      info("Asking the provider for its model list...");
      const probedUrl = config.providerUrl;
      void listProviderModels(probedUrl).then((models) => {
        if (config.providerUrl !== probedUrl) return;
        if (models === null) {
          info("Provider did not answer the model list (/models unreachable).");
        } else if (models.length === 0) {
          info("Provider answered but lists no models.");
        } else {
          info(models.join("\n"));
        }
      });
      return;
    }

    case "mcp": {
      const usage =
        "Usage: /mcp · /mcp add <name> stdio <command> [args...] · /mcp add <name> http <url>\n/mcp remove <name> · /mcp on|off <name> · /mcp reconnect [name]";
      const parts = rest.length ? rest.split(/\s+/) : [];
      const sub = (parts[0] ?? "").toLowerCase();
      if (!sub || sub === "list") {
        info(
          config.mcpServers.length
            ? config.mcpServers.map(mcpStatusLine).join("\n")
            : "No MCP connections. /mcp add <name> stdio <command> [args...] or /mcp add <name> http <url>.",
        );
        return;
      }
      if (sub === "add") {
        const name = parts[1] ?? "";
        const transport = (parts[2] ?? "").toLowerCase();
        const tail = parts.slice(3);
        if (!name || (transport !== "stdio" && transport !== "http") || !tail.length) {
          info(usage);
          return;
        }
        if (config.mcpServers.some((s) => s.name === name)) {
          info(`MCP "${name}" already exists: /mcp remove ${name} first.`);
          return;
        }
        const entry: McpServerConfig =
          transport === "stdio"
            ? { name, transport, command: tail[0], args: tail.slice(1), enabled: true }
            : { name, transport, url: tail[0], enabled: true };
        config.mcpServers.push(entry);
        saveConfig(config);
        connectMcpOne(entry);
        info(`MCP "${name}" added (${transport}).`);
        return;
      }
      if (sub === "remove" || sub === "rm") {
        const name = parts[1] ?? "";
        const at = config.mcpServers.findIndex((s) => s.name === name);
        if (at === -1) {
          info(`No MCP connection named "${name}".`);
          return;
        }
        config.mcpServers.splice(at, 1);
        saveConfig(config);
        closeMcpOne(name);
        info(`MCP "${name}" removed.`);
        return;
      }
      if (sub === "on" || sub === "off") {
        const name = parts[1] ?? "";
        const entry = config.mcpServers.find((s) => s.name === name);
        if (!entry) {
          info(`No MCP connection named "${name}".`);
          return;
        }
        entry.enabled = sub === "on";
        saveConfig(config);
        if (entry.enabled) connectMcpOne(entry);
        else closeMcpOne(name);
        info(`MCP "${name}" ${entry.enabled ? "enabled" : "disabled"}.`);
        return;
      }
      if (sub === "reconnect") {
        const name = parts[1] ?? "";
        const targets = name
          ? config.mcpServers.filter((s) => s.name === name)
          : config.mcpServers;
        if (!targets.length) {
          info(`No MCP connection named "${name}".`);
          return;
        }
        for (const entry of targets) {
          closeMcpOne(entry.name);
          if (entry.enabled) connectMcpOne(entry);
        }
        info(name ? `Reconnecting MCP "${name}"...` : "Reconnecting all enabled MCP servers...");
        return;
      }
      info(usage);
      return;
    }

    case "url":
      if (!rest) {
        info(`Current provider URL: ${config.providerUrl}`);
      } else {
        config.providerUrl = rest;
        saveConfig(config);
        info(`Provider URL set to ${config.providerUrl}`);
        startContextDetection();
      }
      return;

    case "key":
      if (!rest || rest === "clear" || rest === "-") {
        config.apiKey = "";
        saveConfig(config);
        info("API key cleared.");
      } else {
        config.apiKey = rest;
        saveConfig(config);
        info("API key set.");
      }
      return;

    case "shell":
      if (rest !== "bash" && rest !== "pwsh") {
        info("Usage: /shell bash | pwsh");
      } else {
        config.shell = rest;
        saveConfig(config);
        info(`Tool shell set to ${rest}`);
      }
      return;

    case "maxctx":
      if (!rest) {
        info(`Current max context: ${config.maxContext}`);
      } else {
        const n = parsePositiveInt(rest);
        if (n === null) {
          info("Max context must be a positive integer.");
        } else {
          config.maxContext = n;
          saveConfig(config);
          info(`Max context set to ${n}`);
        }
      }
      return;

    case "reasoning":
      if (!rest) {
        info(`Current reasoning context: ${config.reasoningInContext ? "include" : "exclude"}`);
      } else if (rest === "include" || rest === "exclude") {
        config.reasoningInContext = rest === "include";
        saveConfig(config);
        info(`Reasoning is now ${rest} in context.`);
      } else {
        info("Usage: /reasoning include | exclude");
      }
      return;

    case "think":
      if (!rest) {
        info(`Current reasoning display: ${config.showReasoning ? "show" : "hide"}`);
      } else if (rest === "show" || rest === "hide") {
        config.showReasoning = rest === "show";
        saveConfig(config);
        info(`Reasoning is now ${rest} in the transcript.`);
      } else {
        info("Usage: /think show | hide");
      }
      return;

    case "nick": {
      // The transcript's user label. Displayed in a fixed 8-cell column,
      // so longer names are clipped in the chat (the full name is kept).
      if (!rest) {
        info(`Current user label: ${config.userNick || "user"}`);
      } else if (rest.toLowerCase() === "reset") {
        config.userNick = "";
        saveConfig(config);
        info('User label reset to "user".');
      } else {
        const nick = rest.replace(/\s+/g, " ").trim();
        if (!nick) {
          info("Usage: /nick <name> | /nick reset");
          return;
        }
        config.userNick = nick;
        saveConfig(config);
        const clipped = displayWidth(nick) > 8 ? " (shown clipped to 8 cells)" : "";
        info(`User label set to "${nick}".${clipped}`);
      }
      bumpTranscript();
      drawNow();
      return;
    }

    case "shellmode":
      if (!rest) {
        info(`Current shell mode: ${config.shellMode}`);
      } else if (rest === "auto" || rest === "confirm") {
        config.shellMode = rest;
        saveConfig(config);
        info(`Shell mode set to ${rest}.`);
      } else {
        info("Usage: /shellmode auto | confirm");
      }
      return;

    case "maxsteps":
      if (!rest) {
        info(`Current max steps: ${config.maxSteps > 0 ? config.maxSteps : "unlimited"}`);
      } else {
        const n = rest.trim().toLowerCase() === "unlimited" ? 0 : parsePositiveInt(rest);
        if (n === null) info("Max steps must be a positive integer or 'unlimited'.");
        else {
          config.maxSteps = n;
          saveConfig(config);
          info(n === 0 ? "Max steps set to unlimited." : `Max steps set to ${n}.`);
        }
      }
      return;

    case "maxtoolcalls":
      if (!rest) {
        info(`Current max tool calls: ${config.maxToolCalls > 0 ? config.maxToolCalls : "unlimited"}`);
      } else {
        const n = rest.trim().toLowerCase() === "unlimited" ? 0 : parsePositiveInt(rest);
        if (n === null) info("Max tool calls must be a positive integer or 'unlimited'.");
        else {
          config.maxToolCalls = n;
          saveConfig(config);
          info(n === 0 ? "Max tool calls set to unlimited." : `Max tool calls set to ${n}.`);
        }
      }
      return;

    case "maxrepeat":
      if (!rest) {
        info(`Current repeated-call limit: ${config.maxRepeatedCalls}`);
      } else {
        const n = parsePositiveInt(rest);
        if (n === null) info("Repeated-call limit must be a positive integer.");
        else {
          config.maxRepeatedCalls = n;
          saveConfig(config);
          info(`Repeated-call limit set to ${n}.`);
        }
      }
      return;

    case "reserve":
      if (!rest) {
        info(`Current context reserve: ${config.contextReserve}`);
      } else {
        const n = parseNonNegativeInt(rest);
        if (n === null) info("Context reserve must be a non-negative integer.");
        else {
          config.contextReserve = n;
          saveConfig(config);
          info(`Context reserve set to ${n}.`);
        }
      }
      return;

    case "toolchars":
      if (!rest) {
        info(`Current max tool output chars: ${config.maxToolOutputChars}`);
      } else {
        const n = parsePositiveInt(rest);
        if (n === null) info("Max tool output chars must be a positive integer.");
        else {
          config.maxToolOutputChars = n;
          saveConfig(config);
          info(`Max tool output chars set to ${n}.`);
        }
      }
      return;

    case "outside":
      if (!rest) {
        info(`Current workspace mode: ${config.allowOutsideWorkspace ? "allow" : "strict"}`);
      } else if (rest === "strict" || rest === "allow") {
        config.allowOutsideWorkspace = rest === "allow";
        saveConfig(config);
        info(`Workspace mode set to ${rest}.`);
      } else {
        info("Usage: /outside strict | allow");
      }
      return;

    case "retries":
      if (!rest) {
        info(`Current retry count: ${config.maxRetries}`);
      } else {
        const n = parseNonNegativeInt(rest);
        if (n === null) info("Retry count must be a non-negative integer.");
        else {
          config.maxRetries = n;
          saveConfig(config);
          info(`Retry count set to ${n}.`);
        }
      }
      return;

    case "compact":
      void compactNow();
      return;

    case "compactcfg": {
      const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
      const arg = rest.slice(sub.length).trim();

      if (!sub || sub === "show") {
        info(
          [
            `compaction trigger:  ${config.compactTriggerPercent}% + log grace ` +
              `(fires at ${compactionTriggerTokens(config).toLocaleString("en-US")} tokens)`,
            `keep tokens:        ${config.compactKeepTokens}`,
            `summary box:        ${config.compactShowSummary ? "on" : "off"}`,
            `instructions:      ${config.compactInstructions}`,
          ].join("\n"),
        );
        return;
      }

      if (sub === "trigger") {
        if (!arg) {
          info(`Current compaction trigger: ${config.compactTriggerPercent}%`);
        } else {
          const n = parsePositiveInt(arg);
          if (n === null || n > 100) {
            info("Compaction trigger must be an integer from 1 to 100.");
          } else {
            config.compactTriggerPercent = n;
            saveConfig(config);
            info(`Compaction trigger set to ${n}%.`);
          }
        }
        return;
      }

      if (sub === "keep") {
        if (!arg) {
          info(`Current keep tokens: ${config.compactKeepTokens}`);
        } else {
          const n = parsePositiveInt(arg);
          if (n === null) {
            info("Keep tokens must be a positive integer.");
          } else {
            config.compactKeepTokens = n;
            saveConfig(config);
            info(`Keep tokens set to ${n}.`);
          }
        }
        return;
      }

      if (sub === "instr" || sub === "instructions") {
        if (!arg) {
          info(`Current compaction instructions: ${config.compactInstructions}`);
        } else {
          config.compactInstructions = arg;
          saveConfig(config);
          info("Compaction instructions updated.");
        }
        return;
      }

      if (sub === "summary") {
        if (!arg) {
          info(`Compaction summary display: ${config.compactShowSummary ? "on" : "off"}`);
        } else if (arg !== "on" && arg !== "off") {
          info("Usage: /compactcfg summary on|off");
        } else {
          config.compactShowSummary = arg === "on";
          saveConfig(config);
          info(`Compaction summary display ${arg}.`);
        }
        return;
      }

      info(
        "Usage: /compactcfg [show | trigger <percent> | keep <tokens> | instr <text> | summary on|off]",
      );
      return;
    }

    case "queue":
      if (!rest) {
        if (state.queue.length === 0) {
          info(state.pendingShell.length
            ? "Queue is empty (a background shell result waits for the next step)."
            : "Queue is empty.");
        } else {
          info(`Queued messages:\n${state.queue.map((m, i) => `${i + 1}. ${m}`).join("\n")}`);
        }
      } else if (rest === "recover") {
        recoverQueuedMessage();
      } else if (rest === "clear") {
        state.queue = [];
        info("Queue cleared.");
      } else {
        info("Usage: /queue [recover|clear]");
      }
      return;

    case "sessions": {
      const sessions = readAllSessions();
      if (sessions.length === 0) {
        info("No saved sessions.");
      } else {
        info(
          sessions
            .slice(0, 20)
            .map(
              (session) =>
                `  ${session.id}  ${session.name}  ${session.updatedAt}`,
            )
            .join("\n"),
        );
      }
      return;
    }

    case "resume":
      resumeSession(rest);
      return;

    case "new":
      startNewSession(rest || undefined);
      return;

    case "save":
      saveCurrentSession();
      info(`Saved session ${state.session.name} (${state.session.id}).`);
      return;

    case "session": {
      const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
      const arg = rest.slice(sub.length).trim();

      if (!sub || sub === "show") {
        info(
          [
            `session: ${state.session.name}`,
            `id:      ${state.session.id}`,
            `created: ${state.session.createdAt}`,
            `updated: ${state.session.updatedAt}`,
            `file:    ${sessionFilePath(state.session.id)}`,
            `log:     ${sessionLogPath(state.session.id)}`,
            `messages: ${state.messages.length}`,
            `entries:  ${state.entries.length}`,
          ].join("\n"),
        );
        return;
      }

      if (sub === "name") {
        if (!arg) {
          info("Usage: /session name <name>");
        } else {
          state.session.name = stripControls(arg);
          state.titleState = "manual";
          setMemorySource(arg);
          saveCurrentSession();
          logAction("session_rename", {
            id: state.session.id,
            name: state.session.name,
          });
          info(`Session renamed to ${state.session.name}.`);
        }
        return;
      }

      if (sub === "log") {
        const n = parsePositiveInt(arg) ?? 40;
        const lines = sessionLogLines(state.session.id, n);
        info(
          lines.length
            ? `Session log (${sessionLogPath(state.session.id)}):\n${lines.join("\n")}`
            : "Session log is empty.",
        );
        return;
      }

      if (sub === "path") {
        info(
          `Session file: ${sessionFilePath(state.session.id)}\n` +
            `Session log:  ${sessionLogPath(state.session.id)}`,
        );
        return;
      }

      info("Usage: /session [show | name <name> | log [n] | path]");
      return;
    }

    case "actions": {
      const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();

      if (!sub || sub === "show") {
        const lines = actionLines(40);
        info(
          [
            `action log: ${ACTION_LOG_FILE}`,
            lines.length ? lines.join("\n") : "(empty)",
          ].join("\n"),
        );
        return;
      }

      if (sub === "path") {
        info(`Action log: ${ACTION_LOG_FILE}`);
        return;
      }

      if (sub === "clear") {
        clearActionLog();
        info("Action log cleared.");
        return;
      }

      info("Usage: /actions [show | path | clear]");
      return;
    }

    case "debug": {
      const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
      const arg = rest.slice(sub.length).trim();

      if (!sub || sub === "show") {
        const lines = debugLines(40);
        info(
          [
            `debug: ${config.debugEnabled ? "on" : "off"}`,
            `channels: ${config.debugChannels.join(", ") || "(none)"}`,
            `log: ${DEBUG_FILE}`,
            lines.length ? lines.join("\n") : "(empty)",
          ].join("\n"),
        );
        return;
      }

      if (sub === "on") {
        config.debugEnabled = true;
        saveConfig(config);
        debugCall(config, "config", "debug_on");
        info("Debug logging enabled.");
        return;
      }

      if (sub === "off") {
        debugCall(config, "config", "debug_off");
        config.debugEnabled = false;
        saveConfig(config);
        info("Debug logging disabled.");
        return;
      }

      if (sub === "channels") {
        if (!arg) {
          info(`Enabled channels: ${config.debugChannels.join(", ") || "(none)"}`);
          return;
        }

        const channels =
          arg.toLowerCase() === "all"
            ? [...DEBUG_CHANNELS]
            : arg
                .split(",")
                .map((channel) => channel.trim().toLowerCase())
                .filter((channel) => channel.length > 0);

        const invalid = channels.filter(
          (channel) => !DEBUG_CHANNELS.includes(channel as DebugChannel),
        );

        if (channels.length === 0) {
          info("At least one debug channel is required.");
        } else if (invalid.length > 0) {
          info(`Unknown debug channel(s): ${invalid.join(", ")}`);
        } else {
          config.debugChannels = channels;
          saveConfig(config);
          debugCall(config, "config", "channels", { channels });
          info(`Debug channels set to: ${channels.join(", ")}`);
        }
        return;
      }

      if (sub === "channel") {
        const parts = arg.split(/\s+/);
        const name = (parts[0] ?? "").toLowerCase();
        const action = (parts[1] ?? "").toLowerCase();

        if (!DEBUG_CHANNELS.includes(name as DebugChannel)) {
          info(`Unknown debug channel: ${name || "(none)"}`);
          return;
        }

        if (action === "on") {
          if (!config.debugChannels.includes(name)) config.debugChannels.push(name);
          saveConfig(config);
          debugCall(config, "config", "channel_on", { channel: name });
          info(`Debug channel ${name} enabled.`);
        } else if (action === "off") {
          config.debugChannels = config.debugChannels.filter((channel) => channel !== name);
          saveConfig(config);
          debugCall(config, "config", "channel_off", { channel: name });
          info(`Debug channel ${name} disabled.`);
        } else {
          info("Usage: /debug channel <name> on|off");
        }
        return;
      }

      if (sub === "clear") {
        clearDebugLog();
        info("Debug log cleared.");
        return;
      }

      info(
        "Usage: /debug [show | on | off | channels <list> | channel <name> on|off | clear]",
      );
      return;
    }

    case "memory": {
      const sub = (rest.split(/\s+/)[0] ?? "").toLowerCase();
      const arg = rest.slice(sub.length).trim();
      const usage =
        [
          "Usage: /memory [command]",
          "  (none)                summary and paths",
          "  manage                open the memory manager popup",
          "  list [kind]           list memories (newest/pinned first)",
          "  show <id>             show one memory with its history",
          '  add "<text>" [--kind=note|preference|decision|fact|reference] [--title=] [--tags=a,b] [--pin]',
          '  note <id> "<text>"    append a line to a memory',
          "  set <id> field=value  edit kind|title|content|tags|source|pinned",
          "  pin <id> | unpin <id> keep a memory at the top of the injected block",
          "  del <id>              delete a memory",
          "  search <text>         search every memory, all kinds",
          "  stats | path | export regenerate MEMORY.md",
          "  on | off              include memory in the system prompt",
          "  limit <chars>         injection budget",
        ].join("\n");

      if (sub === "manage") {
        openMemoryManager();
        return;
      }

      if (!sub) {
        const paths = memoryPaths();
        info(
          [
            `memories: ${countMemories()} (injection: ${config.memoryEnabled ? "on" : "off"}, budget ${config.memoryMaxChars} chars)`,
            `db:  ${paths.db}`,
            `md:  ${paths.md} (generated snapshot)`,
            usage,
          ].join("\n"),
        );
        return;
      }

      if (sub === "list") {
        if (arg && arg !== "all" && !(MEMORY_KINDS as readonly string[]).includes(arg)) {
          info(`Unknown memory kind "${arg}". use: ${MEMORY_KINDS.join("|")}`);
          return;
        }
        const rows = listMemories(arg || undefined);
        if (!rows.length) {
          info(arg ? `No memories of kind "${arg}".` : "No memories yet. Add one with /memory add \"...\".");
        } else {
          info(
            [
              `${rows.length} memor${rows.length === 1 ? "y" : "ies"}${arg ? ` [${arg}]` : ""}:`,
              ...rows
                .slice(0, 30)
                .map(
                  (r) =>
                    `  #${String(r.id).padEnd(4)}${r.pinned ? " PIN" : "   "} ${r.kind.padEnd(11)} ${
                      r.title ? `${r.title}: ` : ""
                    }${r.content.replace(/\s+/g, " ").slice(0, 100)}`,
                ),
              rows.length > 30 ? `  … ${rows.length - 30} more …` : "",
            ]
              .filter(Boolean)
              .join("\n"),
          );
        }
        return;
      }

      if (sub === "search") {
        if (!arg) {
          info("Usage: /memory search <text>");
          return;
        }
        const rows = searchMemories(arg);
        info(
          rows.length
            ? [
                `${rows.length} match(es) for "${arg}":`,
                ...rows
                  .slice(0, 30)
                  .map(
                    (r) =>
                      `  #${String(r.id).padEnd(4)}${r.pinned ? " PIN" : "   "} ${r.kind.padEnd(11)} ${
                        r.title ? `${r.title}: ` : ""
                      }${r.content.replace(/\s+/g, " ").slice(0, 100)}`,
                  ),
              ].join("\n")
            : `No memories match "${arg}".`,
        );
        return;
      }

      if (sub === "show") {
        const id = Number(arg);
        if (!Number.isInteger(id) || id <= 0) {
          info("Usage: /memory show <id>");
          return;
        }
        const found = getMemory(id);
        if (!found) {
          info(`No memory #${id}.`);
          return;
        }
        const events = memoryEvents(id);
        info(
          [
            `#${found.id}  [${found.kind}]${found.pinned ? "  pinned" : ""}`,
            found.title ? `title  : ${found.title}` : "",
            `content: ${found.content}`,
            found.tags ? `tags   : ${found.tags}` : "",
            found.source ? `source : ${found.source}` : "",
            `created: ${found.created}   updated: ${found.updated}`,
            events.length ? "history:" : "",
            ...events.map((e) => `  ${e.at}  ${e.what}`),
          ]
            .filter(Boolean)
            .join("\n"),
        );
        return;
      }

      if (sub === "add") {
        const parsed = parseMemoryArgs(arg);
        if (!parsed.text.trim()) {
          info('Usage: /memory add "<text>" [--kind=...] [--title=...] [--tags=a,b] [--pin]');
          return;
        }
        try {
          const saved = addMemory({
            content: parsed.text,
            kind: parsed.flags.kind,
            title: parsed.flags.title,
            tags: parsed.flags.tags,
            source: parsed.flags.source,
            pin: parsed.pin,
          });
          memoryChanged("add", { id: saved.id, kind: saved.kind });
          // Keep it out of the frozen block; land the notice at the end of
          // the chat so the model still sees it on the next request.
          memorySavedThisSession(state, saved);
          info(`Saved memory #${saved.id} [${saved.kind}]${saved.pinned ? " pinned" : ""}.`);
        } catch (error) {
          info(`memory: ${(error as Error).message}`);
        }
        return;
      }

      if (sub === "note") {
        const id = Number((arg.split(/\s+/)[0] ?? "").trim());
        const text = arg.slice(String(arg.split(/\s+/)[0] ?? "").length).trim();
        if (!Number.isInteger(id) || id <= 0 || !text) {
          info('Usage: /memory note <id> "<text>"');
          return;
        }
        try {
          noteMemory(id, parseMemoryArgs(text).text || text);
          memoryChanged("note", { id });
          info(`Noted #${id}.`);
        } catch (error) {
          info(`memory: ${(error as Error).message}`);
        }
        return;
      }

      if (sub === "set") {
        const parts = arg.split(/\s+/);
        const id = Number(parts[0] ?? "");
        const patch: Record<string, unknown> = {};
        for (const token of parts.slice(1)) {
          const eq = token.indexOf("=");
          if (eq < 0) {
            info(`memory: bad arg "${token}" (want field=value)`);
            return;
          }
          const field = token.slice(0, eq).replace(/-/g, "_");
          if (!["kind", "title", "content", "tags", "source", "pinned"].includes(field)) {
            info(`memory: bad field "${field}". use: kind, title, content, tags, source, pinned`);
            return;
          }
          const value = token.slice(eq + 1);
          patch[field] = field === "pinned" ? /^(1|true|yes|on)$/i.test(value) : value;
        }
        if (!Number.isInteger(id) || id <= 0 || !Object.keys(patch).length) {
          info("Usage: /memory set <id> field=value ...");
          return;
        }
        try {
          updateMemory(id, patch as never);
          memoryChanged("set", { id, fields: Object.keys(patch) });
          info(`Updated #${id}.`);
        } catch (error) {
          info(`memory: ${(error as Error).message}`);
        }
        return;
      }

      if (sub === "pin" || sub === "unpin") {
        const id = Number(arg);
        if (!Number.isInteger(id) || id <= 0) {
          info(`Usage: /memory ${sub} <id>`);
          return;
        }
        try {
          setPinned(id, sub === "pin");
          memoryChanged(sub, { id });
          info(`${sub === "pin" ? "Pinned" : "Unpinned"} #${id}.`);
        } catch (error) {
          info(`memory: ${(error as Error).message}`);
        }
        return;
      }

      if (sub === "del" || sub === "rm") {
        const id = Number(arg);
        if (!Number.isInteger(id) || id <= 0) {
          info("Usage: /memory del <id>");
          return;
        }
        if (!deleteMemory(id)) {
          info(`No memory #${id}.`);
          return;
        }
        memoryChanged("del", { id });
        info(`Deleted memory #${id}.`);
        return;
      }

      if (sub === "stats") {
        const s = memoryStats();
        info(
          [
            `memories: ${s.total}  pinned: ${s.pinned}`,
            ...Object.entries(s.byKind).map(([kind, n]) => `  ${kind.padEnd(11)} ${n}`),
            `last change: ${s.updated || "(never)"}`,
            `injection: ${config.memoryEnabled ? "on" : "off"} (budget ${config.memoryMaxChars} chars)`,
            `db: ${MEMORY_DB_PATH}`,
            `md: ${MEMORY_MD_PATH}`,
          ].join("\n"),
        );
        return;
      }

      if (sub === "path") {
        const paths = memoryPaths();
        info(`Memory db:  ${paths.db}\nMemory md:  ${paths.md} (generated, do not hand-edit)`);
        return;
      }

      if (sub === "export" || sub === "sync") {
        syncMemoryMd();
        logAction("memory_export", { md: MEMORY_MD_PATH });
        info(`Regenerated ${MEMORY_MD_PATH} from ${MEMORY_DB_PATH}.`);
        return;
      }

      if (sub === "on" || sub === "off") {
        config.memoryEnabled = sub === "on";
        saveConfig(config);
        applySystemPrompt(state, true);
        saveCurrentSession();
        logAction("memory_toggle", { enabled: config.memoryEnabled });
        info(`Cross-session memory injection ${sub === "on" ? "enabled" : "disabled"}.`);
        return;
      }

      if (sub === "limit") {
        const n = parseNonNegativeInt(arg);
        if (n === null) {
          info(`Current memory injection budget: ${config.memoryMaxChars} characters.`);
        } else {
          config.memoryMaxChars = n;
          saveConfig(config);
          applySystemPrompt(state, true);
          saveCurrentSession();
          info(`Memory injection budget set to ${n} characters.`);
        }
        return;
      }

      info(usage);
      return;
    }

    case "guard":
      info(
        [
          `max steps:           ${config.maxSteps > 0 ? config.maxSteps : "unlimited"}`,
          `max tool calls:      ${config.maxToolCalls > 0 ? config.maxToolCalls : "unlimited"}`,
          `max repeated calls:  ${config.maxRepeatedCalls}`,
          `context reserve:     ${config.contextReserve}`,
          `max tool chars:      ${config.maxToolOutputChars}`,
          `provider retries:    ${config.maxRetries}`,
          `compact trigger:     ${compactionTriggerTokens(config).toLocaleString("en-US")} tokens`,
          `compact keep:        ${config.compactKeepTokens} tokens`,
          `compact instructions: ${config.compactInstructions}`,
          `reasoning context:   ${config.reasoningInContext ? "include" : "exclude"}`,
          `reasoning display:   ${config.showReasoning ? "show" : "hide"}`,
          `shell mode:          ${config.shellMode}`,
          `workspace:           ${config.allowOutsideWorkspace ? "allow" : "strict"}`,
        ].join("\n"),
      );
      return;

    case "visionprompt": {
      // The instruction appended to image reads when vision is on. Unlike
      // the system prompt it is not frozen: it lands on the NEXT image read.
      if (!rest) {
        info(`Current vision prompt: ${config.visionPrompt || "(built-in overview/crop wording)"}`);
      } else if (rest.trim().toLowerCase() === "reset") {
        config.visionPrompt = "";
        saveConfig(config);
        info("Vision prompt reset to the built-in wording.");
      } else {
        config.visionPrompt = rest.trim();
        saveConfig(config);
        info("Vision prompt updated. Applies to the next image read.");
      }
      return;
    }

    case "system":
      if (!rest) {
        info(`Current system prompt: ${config.systemPrompt}`);
      } else {
        config.systemPrompt = rest;
        applySystemPrompt(state, true);
        saveConfig(config);
        info("System prompt updated.");
      }
      return;

    case "status":
      info(
        [
          `model:      ${config.model}`,
          `provider:   ${config.providerUrl}`,
          `shell:      ${config.shell === "bash" ? "bash (Git Bash)" : "pwsh"}`,
          `max ctx:    ${config.maxContext.toLocaleString("en-US")}`,
          `used ctx:   ${state.tokensUsed.toLocaleString("en-US")}`,
          `tok/s:      ${state.speedSession === null ? "—" : state.speedSession.toFixed(1)} session · ${state.speed === null ? "—" : state.speed.toFixed(1)} request · ${state.speedLive === null ? "—" : state.speedLive.toFixed(1)} live`,
          `generated:  ${state.genTokensTotal.toLocaleString("en-US")} tokens in ${(state.inferMsTotal / 1000).toFixed(1)}s of inference`,
          `prefill:    ${state.prefillSpeed === null ? "—" : `${state.prefillSpeed.toFixed(0)} tok/s`}`,
          `reasoning ctx: ${config.reasoningInContext ? "include" : "exclude"}`,
          `reasoning display: ${config.showReasoning ? "show" : "hide"}`,
          `shell mode: ${config.shellMode}`,
          `max steps: ${config.maxSteps > 0 ? config.maxSteps : "unlimited"}`,
          `max tool calls: ${config.maxToolCalls > 0 ? config.maxToolCalls : "unlimited"}`,
          `max repeats: ${config.maxRepeatedCalls}`,
          `reserve: ${config.contextReserve}`,
          `tool chars: ${config.maxToolOutputChars}`,
          `retries: ${config.maxRetries}`,
          `compact trigger: ${compactionTriggerTokens(config).toLocaleString("en-US")} tokens`,
          `compact keep: ${config.compactKeepTokens}`,
          `workspace: ${config.allowOutsideWorkspace ? "allow" : "strict"}`,
          `memory: ${config.memoryEnabled ? "on" : "off"} (${countMemories()} entries, ${config.memoryMaxChars} chars)`,
          `config:     ${CONFIG_FILE}`,
        ].join("\n"),
      );
      return;

    case "tools":
      info(allToolDefinitions().map((tool) => `  ${tool.function.name} — ${tool.function.description}`).join("\n"));
      return;

    default:
      info(`Unknown command "${command}". Use /help.`);
  }
}

interface FileReference {
  raw: string;
  path: string;
}

function parseFileReferences(text: string): FileReference[] {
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
function isShellNotice(text: string): boolean {
  return /^\[shell \d+ finished: /.test(text);
}

function submitPrompt(text: string, st: AppState = state): void {
  const shellNotice = isShellNotice(text);
  // The user typed something: show them the conversation again. A delivered
  // shell result does not: an open output pane stays open (its result is in
  // the transcript either way, and the tab is still there to reopen).
  if (!shellNotice) st.jobView = null;
  const refs = shellNotice ? [] : parseFileReferences(text);
  const blocks: string[] = [];
  const attachedImages: string[] = [];

  logAction("prompt", { text: redactSecrets(text, config) });
  addEntry({ kind: shellNotice ? "tool" : "user", text }, st);
  st.suggestions = null;

  for (const ref of refs) {
    try {
      if (isImagePath(ref.path)) {
        const abs = resolvePath(process.cwd(), ref.path);
        attachedImages.push(abs);
        const note = config.imageVision
          ? `[image: ${abs} — shown to the user as a thumbnail in the chat. The picture is attached to this message: analyse its content with your vision.]`
          : `[image: ${abs} — shown to the user as a thumbnail in the chat. Its pixels are not returned as text.]`;
        blocks.push(`Attached image ${ref.path}:\n${note}`);
        addEntry({
          kind: "tool",
          text: note,
          fileRead: true,
          imagePath: abs,
          collapsed: true,
        }, st);
        logAction("attach", { path: ref.path, ok: true, image: true });
        info(`Attached ${ref.raw}`);
        continue;
      }
      const output = readFileForPrompt(ref.path, config, process.cwd());
      blocks.push(`Attached file ${ref.path}:\n${redactSecrets(output, config)}`);
      addEntry({
        kind: "tool",
        text: redactSecrets(output, config),
        fileRead: true,
        filePath: ref.path,
        collapsed: true,
      }, st);
      logAction("attach", { path: ref.path, ok: true });
      info(`Attached ${ref.raw}`);
    } catch (error) {
      const message = (error as Error).message;
      blocks.push(`Attached file ${ref.path}:\nCould not read: ${message}`);
      logAction("attach", { path: ref.path, ok: false, error: message });
      info(`Could not read ${ref.raw}: ${message}`);
    }
  }

  const content = blocks.length
    ? `${text}\n\nAttached files:\n\n${blocks.join("\n\n")}`
    : text;

  // Auto-name the session the moment its first prompt arrives: cut a short
  // title from the prompt so the resume picker shows something meaningful
  // right away; refineSessionTitle() polishes it after the first reply.
  if (st.titleState === "default") {
    const title = stripControls(heuristicTitle(text));
    if (title) {
      st.session.name = title;
      st.titleState = "heuristic";
      if (st === state) setMemorySource(title);
      logAction("session_autotitle", { source: "prompt", title });
    }
  }

  const userMessage: ChatMessage = { role: "user", content };
  st.messages.push(userMessage);
  drawNow();
  saveCurrentSession(st);
  if (attachedImages.length && config.imageVision) {
    // The model is meant to see attached pictures: encode them first so the
    // vision tower actually receives them, then start the turn.
    void Promise.all(attachedImages.map((p) => loadVisionImage(p)))
      .then((urls) => {
        const good = urls.filter((u): u is string => u !== null);
        if (good.length) userMessage.images = good;
        void runTurn(st);
      })
      .catch(() => void runTurn(st));
  } else {
    void runTurn(st);
  }
}

/** Background shell jobs, keyed by id; each remembers the tab that started
 * it so results land in the right conversation. Drives the subtask tabs in
 * the header and the animated status spinner. `inspected` records whether the
 * user ever opened the job's tab: a job nobody looked at retires its tab once
 * the result has been delivered into the conversation, while an inspected one
 * stays open until the user closes it with its ×. */
const shellJobs = new Map<number, { job: ShellJob; owner: AppState; inspected: boolean }>();

/**
 * Inject everything the user queued (and any finished background shell
 * output) into the running conversation at a step boundary: after a
 * completed tool round, or instead of ending the turn on a plain reply.
 * The model sees them on the next API call rather than after the turn.
 * Returns true when something was injected.
 */
function drainQueueIntoContext(st: AppState = state, shellOnly = false): boolean {
  let injected = false;
  // Background shell results land first: they are context the model asked
  // for, not the user's next instruction, and they arrived before anything
  // currently in the user queue.
  for (const message of st.pendingShell.splice(0, st.pendingShell.length)) {
    addEntry({ kind: "tool", text: message }, st);
    st.messages.push({ role: "user", content: message });
    logAction("queue_injected", { message: redactSecrets(message, config), source: "shell" });
    debugCall(config, "queue", "inject", {
      message: redactSecrets(message, config),
      source: "shell",
    });
    injected = true;
  }
  if (!shellOnly) {
    for (const message of st.queue.splice(0, st.queue.length)) {
      addEntry({ kind: isShellNotice(message) ? "tool" : "user", text: message }, st);
      st.messages.push({ role: "user", content: message });
      logAction("queue_injected", { message: redactSecrets(message, config) });
      debugCall(config, "queue", "inject", {
        message: redactSecrets(message, config),
      });
      injected = true;
    }
  }
  if (!injected) return false;
  st.suggestions = null;
  drawNow();
  return true;
}

/**
 * A shell command outlived the foreground grace: deliver its output when it
 * lands. While the app is busy the output waits in the tab's pending-shell
 * list (injected into the context at the next step boundary, kept out of the
 * user queue); when idle it starts a fresh turn.
 */
/**
 * Apply a new zoom/center to the open image popup. The full-fit decode (always
 * cached while the popup is open) supplies the original dimensions; the crop
 * is re-decoded at the popup's pixel budget so zooming shows real detail.
 */
function adjustPopupView(zoom: number, cx?: number, cy?: number): void {
  const p = state.imagePopup;
  if (!p) return;
  const { pw, ph } = popupBudget();
  const full = peekImage(p.path, pw, ph);
  if (!full) return;
  const view = imageCropFor(
    full.origW,
    full.origH,
    zoom,
    cx ?? (p.cx || full.origW / 2),
    cy ?? (p.cy || full.origH / 2),
  );
  p.zoom = Math.min(32, Math.max(1, zoom));
  p.cx = view.cx;
  p.cy = view.cy;
  p.crop = p.zoom > 1 ? { x: view.x, y: view.y, w: view.w, h: view.h } : null;
  if (p.crop) void loadImage(p.path, pw, ph, p.crop).then(() => drawNow());
  drawNow();
}

/**
 * Send the image popup's current view to the model: the crop on screen is
 * re-encoded at full vision resolution and arrives as a fresh user message
 * with the picture attached — the model's magnifying glass, so zooming in
 * the TUI helps it too, not just the user.
 */
function sendPopupViewToModel(): void {
  const p = state.imagePopup;
  if (!p) return;
  const st = state;
  if (st.streaming) {
    info("The model is busy — send the view again when the turn ends.");
    return;
  }
  if (!config.imageVision) {
    info("Image vision is off — enable it in the config menu to share views.");
    return;
  }
  const { pw, ph } = popupBudget();
  const full = peekImage(p.path, pw, ph);
  const zoomPct = Math.round(p.zoom * 100);
  const crop = p.crop;
  const where = crop
    ? `a ${crop.w}x${crop.h}px crop at (${crop.x},${crop.y}) of ${full ? `${full.origW}x${full.origH}` : "the full image"}, zoom ${zoomPct}%`
    : `the full picture, zoom ${zoomPct}%`;
  const text = `[image detail: ${p.path} — ${where} of the same file. The picture is attached: describe the details visible in this region.]`;
  void loadVisionImage(p.path, VISION_DETAIL_SIDE, crop ?? null)
    .then((url) => {
      if (!url) {
        info("Could not encode this view for the model.");
        return;
      }
      addEntry({ kind: "user", text: `detail view: ${p.path} · ${where}` }, st);
      st.messages.push({ role: "user", content: text, images: [url] });
      st.tokensUsed = estimateContextTokens(st.messages);
      saveCurrentSession(st);
      drawNow();
      void runTurn(st);
    })
    .catch(() => info("Could not encode this view for the model."));
}

/** Open a file with the OS default handler (full-resolution image viewing). */
function openImageExternally(path: string): void {
  try {
    const launcher =
      process.platform === "win32"
        ? ["cmd", "/c", "start", ""]
        : process.platform === "darwin"
          ? ["open"]
          : ["xdg-open"];
    Bun.spawn([...launcher, path], { stdout: "ignore", stderr: "ignore" });
    info("Opened in the system viewer.");
  } catch (error) {
    info(`Could not open image: ${(error as Error).message}`);
  }
}

function onShellBackgrounded(job: ShellJob, owner: AppState = state): void {
  shellJobs.set(job.id, { job, owner, inspected: false });
  drawNow();
  void job.finished.then(() => {
    const entry = shellJobs.get(job.id);
    // A finished subtask normally stays open (still listed in the header and
    // the monitor strip, elapsed time frozen) until the user closes its tab —
    // unless nobody ever opened it to inspect: then the result landing in the
    // conversation is the end of its usefulness and the tab retires itself.
    // Only a job the user already killed leaves the map early.
    const retire = !!entry && !entry.inspected;
    if (job.killed) {
      shellJobs.delete(job.id);
      drawNow();
      return;
    }
    const text = `[shell ${job.id} finished: ${job.command}]\n${job.result}`;
    if (owner.streaming || owner.compacting) {
      // Not the user's words: park it out of the user queue and inject it
      // into the context at the next step boundary instead.
      owner.pendingShell.push(text);
      logAction("shell_result_pending", {
        prompt: redactSecrets(text, config),
        pending: owner.pendingShell.length,
        source: "shell",
      });
    } else {
      submitPrompt(text, owner);
    }
    if (retire) {
      shellJobs.delete(job.id);
      if (owner.jobView === job.id) owner.jobView = null;
    }
    drawNow();
  });
}

/** Background jobs still running (finished ones keep their tab, not the spinner). */
function runningShellJobCount(): number {
  let n = 0;
  for (const { job } of shellJobs.values()) if (!job.done) n += 1;
  return n;
}

/**
 * Click on a shell subtask tab's body: open the job's own output pane. The
 * pane belongs to the owning session (the tab switches there first), so Esc
 * or clicking a session tab returns to the conversation. Clicking also marks
 * the job inspected: a subtask the user watched keeps its tab after the
 * result lands, instead of retiring with the others.
 */
function focusShellTab(id: number): void {
  const entry = shellJobs.get(id);
  if (!entry) return;
  const ownerIndex = tabs.indexOf(entry.owner);
  if (ownerIndex < 0) return;
  entry.inspected = true;
  // Clicking the subtask that is already on screen closes the pane again.
  if (ownerIndex === activeTab && entry.owner.jobView === id) {
    exitJobView(entry.owner);
    return;
  }
  if (ownerIndex !== activeTab) switchTab(ownerIndex);
  entry.owner.jobView = id;
  entry.owner.scrollOffset = 0;
  drawNow();
}

/** Leave the shell output pane: back to the owning session's conversation. */
function exitJobView(st: AppState = state): boolean {
  if (st.jobView === null) return false;
  st.jobView = null;
  st.scrollOffset = 0;
  drawNow();
  return true;
}

/**
 * The strip's "clear completed" chip: drop every finished subtask of this
 * tab in one click. Their results are already in the conversation, so the
 * strip lines and header tabs are pure clutter by then; running jobs stay
 * (they are killed one by one with their own ×, never swept).
 */
function clearCompletedJobs(st: AppState = state): void {
  let n = 0;
  for (const [id, entry] of shellJobs) {
    if (entry.owner !== st || !entry.job.done) continue;
    shellJobs.delete(id);
    if (st.jobView === id) st.jobView = null;
    n += 1;
  }
  if (n) info(`Cleared ${n} completed shell${n === 1 ? "" : "s"}.`);
  drawNow();
}

/** The user closed a subtask tab: terminate a running process, drop the tab. */
function killShellJob(id: number): void {
  const entry = shellJobs.get(id);
  if (!entry) return;
  shellJobs.delete(id);
  if (entry.owner.jobView === id) entry.owner.jobView = null;
  if (entry.job.done) {
    info(`Closed shell ${id}.`);
    drawNow();
    return;
  }
  entry.job.kill();
  info(`Stopped shell ${id}.`);
  drawNow();
}

function processQueue(st: AppState = state): void {
  if (st.queue.length === 0) return;
  // A declined served-model gate holds the queue: queued prompts wait
  // until the user acknowledges the engine change with a live prompt.
  if (st.modelPause !== null) return;
  const next = st.queue.shift()!;
  st.scrollOffset = 0;
  logAction("queue_processed", {
    message: redactSecrets(next, config),
    pending: st.queue.length,
  });
  debugCall(config, "queue", "process", {
    message: redactSecrets(next, config),
    pending: st.queue.length,
  });
  submitPrompt(next, st);
}

function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

// --- shell approval: protected processes ---------------------------------------
// Auto mode runs everything except genuinely destructive commands, but a kill
// must never silently take out cucode itself or the local inference server it
// is talking to; those PIDs still confirm.
let inferencePidCache: { port: number; pid: number | null; at: number } | null = null;

function inferenceServerPid(cfg: Config): number | null {
  try {
    const url = new URL(cfg.providerUrl);
    const host = url.hostname;
    if (host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]" && host !== "::1") return null;
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    if (!Number.isFinite(port) || port <= 0) return null;
    const now = Date.now();
    if (inferencePidCache && inferencePidCache.port === port && now - inferencePidCache.at < 5000) {
      return inferencePidCache.pid;
    }
    const pid = findListeningPid(port);
    inferencePidCache = { port, pid, at: now };
    return pid;
  } catch {
    return null;
  }
}

function protectedShellTargets(cfg: Config, command: string): ProtectedTargets {
  // Every live cucode instance, not just this one: a kill aimed at a leftover
  // smoke-test bun must never silently take out the session in another window.
  const pids = liveInstancePids();
  const names = new Set<string>();
  const selfName = (process.execPath ?? "").split(/[\\/]/).pop()?.toLowerCase();
  if (selfName) names.add(selfName);
  // Anything cucode started is fair game, including its own leftover children.
  const targets: ProtectedTargets = { pids, names, spawned: spawnedPids() };
  if (KILL_VERB_RE.test(command)) {
    const pid = inferenceServerPid(cfg);
    if (pid) {
      pids.add(pid);
      // Even if a shell command started this server, killing it out from under
      // a live session is not housekeeping: never treat it as our own child.
      targets.spawned?.delete(pid);
    }
    // A tree kill (/T) also reaches our parents; resolving the chain costs a
    // process-table probe, so only pay it when the command actually asks for T.
    if (isTreeKillCommand(command)) targets.ancestors = new Set(ancestorChain(process.pid));
  }
  return targets;
}

function askConfirmation(
  st: AppState,
  prompt: string,
  opts?: { enterYes?: boolean },
): Promise<boolean> {
  return new Promise((resolve) => {
    st.confirm = {
      prompt: stripControls(prompt),
      resolve,
      ...(opts?.enterYes ? { enterYes: true } : {}),
    };
    drawNow();
  });
}

/**
 * Ask which model the provider actually serves and, when it disagrees with
 * the configured id, block the turn on that fact. A local engine behind the
 * same URL can be swapped between turns (a strata/llama-server restart
 * lands a different GGUF on the same port) and the request log keeps
 * naming the old model, which is how the second tetris attempt ran a whole
 * hour of work through an invisible engine. The prompt is n/Y: bare Enter
 * or y continues on the new engine, n/Esc pauses the tab and its queue
 * until the user sends the next prompt. A provider that lists no models
 * (remote APIs) keeps the previous silent behavior.
 */
async function gateServedModel(st: AppState): Promise<boolean> {
  const probedUrl = config.providerUrl;
  let name: string | null = null;
  try {
    name = await detectProviderModel(probedUrl);
  } catch {
    name = null;
  }
  if (config.providerUrl !== probedUrl) return true;
  if (!name) {
    st.modelPause = null;
    return true;
  }
  const current = config.model.trim();
  if (!current || current === DEFAULT_MODEL) {
    // A fresh install adopts whatever is served, as before.
    await startModelDetection();
    return true;
  }
  if (name === current) {
    st.modelPause = null;
    return true;
  }
  debugCall(config, "api", "model_mismatch", { served: name, configured: current });
  if (await askConfirmation(st, `Provider now serves "${name}" but cucode requests "${current}" - continue`, { enterYes: true })) {
    st.modelPause = null;
    // Continuing IS the decision: adopt the served id as the saved default so
    // the mismatch question does not return on every subsequent prompt.
    debugCall(config, "api", "model_adopted", { from: current, to: name, source: "gate" });
    config.model = name;
    const gateProfile = profileForModel(name);
    if (applyProfile(config, gateProfile)) {
      saveConfig(config);
      applySystemPrompt(st, true);
      info(gateProfile ? `Model profile "${gateProfile.id}" matches the served engine; its knobs and guidance are active.` : "No model profile matches the served engine.");
    }
    info(`Served engine "${name}" adopted and saved as the default model.`);
    return true;
  }
  st.modelPause = name;
  info(`Paused: served model is "${name}". Run /model to adopt it (or restart the engine), then send a prompt to resume.`);
  return false;
}

async function runTurn(st: AppState = state): Promise<void> {
  if (st.streaming) return;

  // Served-model gate: continue or pause (n/Y) before spending a turn on
  // an engine that is not the one this session was configured against.
  if (!(await gateServedModel(st))) return;

  // Per-turn shadows: entries, transcript bumps, notes, and the append-only
  // step log all target THIS tab, even after the user switches away.
  const pendingStepEntries: Entry[] = [];
  const flushStepEntries = (): void => {
    for (const entry of pendingStepEntries) appendSessionEntry(st.session.id, entry);
    pendingStepEntries.length = 0;
    st.evictFloor = 0;
  };
  const addEntry = (entry: Entry): void => {
    if (entry.t === undefined) entry.t = Date.now();
    st.entries.push(entry);
    appendSessionEntry(st.session.id, entry);
    st.entriesRev += 1;
  };
  const bumpTranscript = (): void => {
    st.entriesRev += 1;
  };
  const chatNote = (text: string): void => {
    addEntry({ kind: "info", text });
    drawNow();
  };

  st.streaming = true;
  st.escPending = false;
  st.firstTokenAt = null;
  st.outputTokens = 0;
  st.speed = null;
  st.speedLive = null;
  st.prefillSpeed = null;
  st.stepIndex = 0;
  st.requestStartAt = null;
  speedTarget = st;
  lastSpeedTarget = st;
  startSpeedWorker();

  logAction("turn_start", {
    messages: st.messages.length,
    tokens: estimateContextTokens(st.messages),
  });
  debugCall(config, "turn", "start", {
    messages: st.messages.length,
    tokens: estimateContextTokens(st.messages),
  });

  const controller = new AbortController();
  st.abort = controller;
  const repeatCounts = new Map<string, number>();
  let steps = 0;
  let toolCallCount = 0;
  let stopReason = "";

  drawNow();

  try {
    // maxSteps 0 means unlimited: the loop only ends when the model stops
    // calling tools, the context guardrails bite, or the user interrupts.
    while (config.maxSteps <= 0 || steps < config.maxSteps) {
      const triggerTokens = compactionTriggerTokens(config);
      if (contextTokensGuard(st) > triggerTokens) {
        const before = contextTokensGuard(st);
        const compacted = await compactMessages(st.messages, config);
        st.messages = compacted.messages;
        st.enginePrompt = undefined;
        memoryReinjectAfterCompact(st);
        st.tokensUsed = estimateContextTokens(st.messages);
        logAction("compact_triggered", {
          before,
          after: st.tokensUsed,
          triggerTokens,
        });
        debugCall(config, "compaction", "triggered", {
          before,
          after: st.tokensUsed,
          triggerTokens,
        });
        showCompactionSummary(st, compacted.summary);
        chatNote(
          `Context compaction: ${before.toLocaleString("en-US")} -> ` +
            `${st.tokensUsed.toLocaleString("en-US")} tokens.`,
        );
      }

      const reasoningEntry: Entry = { kind: "reasoning", text: "", t: Date.now() };
      const assistantEntry: Entry = { kind: "assistant", text: "", t: Date.now() };
      pendingStepEntries.length = 0;
      if (config.showReasoning) {
        st.entries.push(reasoningEntry);
        pendingStepEntries.push(reasoningEntry);
      }
      st.entries.push(assistantEntry);
      pendingStepEntries.push(assistantEntry);
      // Eviction must not touch this step's entries until they are logged.
      st.evictFloor = st.entries.length - pendingStepEntries.length;
      bumpTranscript();

      debugCall(config, "api", "request", {
        provider: config.providerUrl,
        model: config.model,
        messages: st.messages.length,
        tools: allToolDefinitions().length,
      });

      // Snapshot the request size so the status bar's ctx readout can grow
      // live with the streamed answer (prompt + generated tokens) instead of
      // freezing until the turn's usage report lands.
      st.promptTokens = estimateContextTokens(st.messages);
      st.tokensUsed = st.promptTokens;
      // Ground truth for the token math: the size of this exact request, so
      // the provider's reported prompt_tokens can be attributed to it and
      // the next step's guard starts from a measured number, not an estimate.
      const requestMessageCount = st.messages.length;
      const requestEstimate = st.promptTokens;
      // Speed is measured per provider request (that is what the engine's
      // own numbers cover too): new step, new clock and token counter. The
      // session totals accumulate separately, in foldRequestSpeed.
      st.stepIndex += 1;
      st.firstTokenAt = null;
      st.outputTokens = 0;
      st.speedCommitted = false;
      st.speedFromEngine = false;
      st.requestStartAt = performance.now();
      // A context-overflow rejection is recoverable: the provider says by how
      // much the request missed the window, so drop the oldest whole turns,
      // recalibrate, and re-issue the request instead of killing the turn.
      let result: Awaited<ReturnType<typeof streamChat>>;
      for (let fit = 0; ; fit += 1) {
      try {
      result = await streamChat({
        config,
        messages: st.messages,
        tools: allToolDefinitions(),
        signal: controller.signal,
        onNotice: (message) => info(message),
        onContent: (chunk) => {
          assistantEntry.text += chunk;
          st.outputTokens += estimateTokens(chunk);
          st.tokensUsed = st.promptTokens + st.outputTokens;
          if (st.firstTokenAt === null) st.firstTokenAt = performance.now();
          postSpeedSample(false, st);
          bumpTranscript();
          requestRender();
        },
        onReasoning: (chunk) => {
          reasoningEntry.text += chunk;
          // Reasoning tokens are generated too: count them for the live ctx
          // figure and the interim tok/s samples.
          st.outputTokens += estimateTokens(chunk);
          st.tokensUsed = st.promptTokens + st.outputTokens;
          if (st.firstTokenAt === null) st.firstTokenAt = performance.now();
          postSpeedSample(false, st);
          bumpTranscript();
          requestRender();
        },
        onToolCall: (chunk) => {
          // A tool call is generated output like any other: the DSML draft
          // never reaches onContent (the filter hides it) and native
          // tool_calls deltas carry no content at all, so without this the
          // live tok/s and ctx readouts sat frozen for the whole stretch of
          // the stream where the model was writing the call.
          st.outputTokens += estimateTokens(chunk);
          st.tokensUsed = st.promptTokens + st.outputTokens;
          if (st.firstTokenAt === null) st.firstTokenAt = performance.now();
          postSpeedSample(false, st);
          requestRender();
        },
      });
      break;
      } catch (error) {
        const overflow = parseContextOverflow((error as Error).message);
        if (!overflow || fit >= 2 || controller.signal.aborted) throw error;
        st.messages = fitMessagesToWindow(st.messages, overflow, requestEstimate, config.maxContext);
        st.enginePrompt = undefined;
        st.tokensUsed = estimateContextTokens(st.messages);
        debugCall(config, "compaction", "overflow_fit", {
          attempt: fit + 1,
          cap: overflow.cap,
          prompt: overflow.prompt,
          messagesAfter: st.messages.length,
          tokensAfter: st.tokensUsed,
        });
        info("Context overflow: dropped the oldest turns to fit the provider window; retrying the request.");
      }
      }

      debugCall(config, "api", "response", {
        contentLength: result.content.length,
        reasoningLength: result.reasoning.length,
        toolCalls: result.toolCalls.length,
        usage: result.usage,
        dsmlTags: result.dsmlTags,
        loopAborted: result.loopAborted,
        finishReason: result.finishReason,
        attempt: result.attempt,
      });

      assistantEntry.text = redactSecrets(result.content, config);
      reasoningEntry.text = redactSecrets(result.reasoning, config);
      flushStepEntries();

      if (result.dsmlTags > 0) {
        info(`DSML tag detected in model output; stripped ${result.dsmlTags} tag(s).`);
      }

      if (result.loopAborted === "repetition") {
        info(
          (result.attempt ?? 1) > 1
            ? "Repetition loop detected again after one nudge-retry; keeping the partial answer."
            : "Repetition loop detected; generation stopped.",
        );
      } else if (result.loopAborted === "reasoning_cap") {
        info(
          (result.attempt ?? 1) > 1
            ? `Thinking budget (${config.maxReasoningChars.toLocaleString("en-US")} chars) exceeded again after one nudge-retry; keeping the partial answer.`
            : `Thinking budget (${config.maxReasoningChars.toLocaleString("en-US")} chars) exceeded; generation stopped.`,
        );
      }

      const usageTotal = result.usage?.total_tokens;

      // Close the request's measurement window: the final sample flushes the
      // worker with the exact completion count when the provider reports one,
      // then the request is folded into the session totals (the status bar's
      // avg figure is a session statistic, not a per-request one).
      const finalTokens = result.usage?.completion_tokens ?? st.outputTokens;
      if (st.firstTokenAt !== null) postSpeedSample(true, st, finalTokens);
      foldRequestSpeed(st, finalTokens, result.timings, result.firstDeltaAt);

      const reasoningForCtx = trimReasoningForContext(result.reasoning, config.reasoningContextChars);
      const assistantContent = config.reasoningInContext && reasoningForCtx
        ? `${result.content}\n\n[reasoning]\n${reasoningForCtx}`
        : result.content;

      if (result.content || result.toolCalls.length || (config.reasoningInContext && result.reasoning)) {
        const abortedTail = result.abortedByUser
          ? "\n\n[generation interrupted by user - the text above is partial, and no tool call from this response was executed]"
          : "";
        st.messages.push({
          role: "assistant",
          content: assistantContent + abortedTail,
          // The executor received the raw draft (invalid JSON becomes a local
          // tool error the model can see); the stored history copy gets the wire
          // repair, so the session file and every later replay stay parseable.
          tool_calls: result.abortedByUser
            ? undefined
            : result.toolCalls.length
              ? sanitizeWireToolCalls(result.toolCalls)
              : undefined,
        });
      }

      if (result.abortedByUser) {
        debugCall(config, "turn", "partial_committed", {
          outputTokens: st.outputTokens,
          contentChars: result.content.length,
          droppedToolCalls: result.toolCalls.length,
        });
        info("Interrupted generation kept in the conversation as a partial turn.");
        if (drainQueueIntoContext(st)) {
          steps += 1;
          continue;
        }
        break;
      }

      if (usageTotal !== undefined) st.tokensUsed = usageTotal;
      else st.tokensUsed = estimateContextTokens(st.messages);

      // Attribute the exact reported prompt size to the request that produced
      // it, so the next steps' compaction gate measures from ground truth
      // instead of the character estimate.
      const reportedPrompt = result.usage?.prompt_tokens;
      st.enginePrompt =
        reportedPrompt !== undefined && reportedPrompt > 0
          ? { tokens: reportedPrompt, messages: requestMessageCount }
          : undefined;

      // Prefer the engine's own measurements over our estimates: llama.cpp
      // reports exact prefill/decode speeds in the final chunk's timings.
      if (result.timings?.predictedPerSecond) {
        st.speed = result.timings.predictedPerSecond;
        st.speedFromEngine = true;
      }
      const ttftMs =
        st.firstTokenAt !== null && st.requestStartAt !== null
          ? st.firstTokenAt - st.requestStartAt
          : null;
      st.prefillSpeed =
        result.timings?.promptPerSecond ??
        (result.usage?.prompt_tokens !== undefined && ttftMs && ttftMs > 0
          ? (result.usage.prompt_tokens / ttftMs) * 1000
          : null);

      if (result.toolCalls.length === 0) {
        const parsed = parseSuggestions(result.content);
        st.suggestions = parsed.items.length ? { items: parsed.items, index: 0 } : null;
        if (parsed.items.length) {
          // The choices live in the popup; keep only the prose in the
          // transcript so the list is not shown twice.
          assistantEntry.text = redactSecrets(parsed.stripped, config);
          if (!assistantEntry.text.trim()) assistantEntry.hidden = true;
        }
        // Queued input keeps the turn alive: the model answers it right away
        // instead of waiting for a brand-new turn after the turn ends.
        if (drainQueueIntoContext(st)) {
          steps += 1;
          continue;
        }
        break;
      }

      let broke = false;

      // Handle one finished call: transcript box, logs, vision attach and
      // the tool message back to the model. Runs per call as results land,
      // so with parallel execution they arrive in completion order; each
      // message carries its own call id, so that order is safe.
      const finishToolCall = async (
        call: (typeof result.toolCalls)[number],
        args: string,
        rawOutput: string,
      ): Promise<void> => {
        const output = redactSecrets(rawOutput, config);
        logAction("tool_result", {
          name: call.function.name,
          outputLength: output.length,
          output: output.slice(0, 300),
        });
        debugCall(config, "tool", "result", {
          name: call.function.name,
          outputLength: output.length,
          output: output.slice(0, 300),
        });
        // Memories saved mid-session never enter the frozen prompt block
        // (prefix cache): the tool result already lands at the end of the
        // chat, and the id is recorded so compaction re-lands it there
        // after the summary rewrite instead of folding it into the block.
        if (call.function.name === "remember" && !output.startsWith("Tool error")) {
          const savedId = Number(/^Saved memory #(\d+)/.exec(output)?.[1] ?? "");
          const row = Number.isInteger(savedId) && savedId > 0 ? getMemory(savedId) : null;
          if (row) memorySavedThisSession(st, row, false);
          logAction("memory_change", { change: "tool_remember" });
          debugCall(config, "memory", "tool_remember", {});
        }
        const callPath = parseToolArguments(args).path;
        const callFilePath = typeof callPath === "string" ? callPath : undefined;
        // Every tool result renders as a collapsed box (like read_file) that
        // the user expands/collapses with a left click.
        const resultImage =
          call.function.name === "read_file" && callFilePath && isImagePath(callFilePath)
            ? resolvePath(process.cwd(), callFilePath)
            : undefined;
        // Two-phase vision: a crop argument means the model is pulling a
        // high-res detail pass; otherwise the attach is the (optionally
        // low-res) overview. maxSide overrides the tier outright.
        const callArgs = call.function.name === "read_file" ? parseToolArguments(args) : null;
        const resultCrop = callArgs ? parseImageCrop(callArgs.crop) : null;
        const resultSide = callArgs ? parseVisionSide(callArgs.maxSide) : null;
        // File edits carry a structured diff: the box draws it merged or
        // side-by-side per config.diffMode, while the model message keeps the
        // full unified text.
        const diffSplit =
          call.function.name === "edit_file" || call.function.name === "write_file"
            ? splitDiffBlock(output)
            : null;
        addEntry({
          kind: "tool",
          text: diffSplit ? diffSplit.head : output,
          fileRead: true,
          toolName: call.function.name,
          filePath: callFilePath,
          imagePath: resultImage,
          diff: diffSplit ? diffSplit.rows : undefined,
          collapsed: true,
          hidden: MEMORY_TOOLS.has(call.function.name) || undefined,
        });
        // Image vision (default on): hand the picture itself to the model's
        // vision tower as an image_url part, scaled + JPEG-encoded and cached
        // per file version. The text summary stays in `content` either way.
        let visionImages: string[] | undefined;
        if (resultImage && config.imageVision) {
          const side =
            resultSide ??
            (resultCrop || !config.visionLowRes ? VISION_DETAIL_SIDE : config.visionOverviewPx);
          const url = await loadVisionImage(resultImage, side, resultCrop);
          if (url) visionImages = [url];
        }
        st.messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.function.name,
          content: output,
          ...(visionImages ? { images: visionImages } : {}),
        });
        // The result just entered the context: the ctx readout follows it
        // immediately, rather than freezing until the next request snapshot.
        st.tokensUsed = estimateContextTokens(st.messages);
        drawNow();
      };

      // Pass 1 (sequential): guardrails, call boxes and shell approvals —
      // confirmations stay one at a time. Everything that survives runs in
      // pass 2.
      const pending: { call: (typeof result.toolCalls)[number]; args: string }[] = [];
      for (const call of result.toolCalls) {
        if (config.maxToolCalls > 0 && toolCallCount >= config.maxToolCalls) {
          stopReason = `Stopped after ${config.maxToolCalls} tool calls.`;
          broke = true;
          break;
        }

        const args = call.function.arguments || "{}";
        const signature = `${call.function.name}\u0000${args}`;
        const currentRepeats = repeatCounts.get(signature) ?? 0;

        if (currentRepeats >= config.maxRepeatedCalls) {
          stopReason = `Stopped after repeated tool call: ${call.function.name}(${args}).`;
          broke = true;
          break;
        }

        repeatCounts.set(signature, currentRepeats + 1);
        toolCallCount += 1;

        const callText = formatToolCall(call.function.name, redactSecrets(args, config));
        const callPath = parseToolArguments(args).path;
        const callFilePath = typeof callPath === "string" ? callPath : undefined;
        const callAsBox = callText.split("\n").length > CALL_BOX_LINE_LIMIT;
        addEntry({
          kind: "tool",
          text: callText,
          fileRead: callAsBox || undefined,
          collapsed: callAsBox || undefined,
          toolName: callAsBox ? call.function.name : undefined,
          filePath: callFilePath,
          hidden: MEMORY_TOOLS.has(call.function.name) || undefined,
        });
        logAction("tool_call", {
          name: call.function.name,
          arguments: redactSecrets(args, config),
        });
        debugCall(config, "tool", "call", {
          name: call.function.name,
          arguments: redactSecrets(args, config),
        });

        if (call.function.name === "shell") {
          const parsedArgs = parseToolArguments(args);
          const command = String(parsedArgs.command ?? "");
          if (config.shellMode === "confirm" || isDangerousCommand(command, protectedShellTargets(config, command))) {
            const approved = await askConfirmation(st, `Run shell command? ${command}`);
            if (!approved) {
              const output = redactSecrets("Shell command cancelled by user.", config);
              logAction("tool_cancelled", { name: call.function.name });
              debugCall(config, "tool", "cancelled", { name: call.function.name });
              addEntry({ kind: "tool", text: output });
              st.messages.push({
                role: "tool",
                tool_call_id: call.id,
                name: call.function.name,
                content: output,
              });
              // The context just grew: move the ctx readout now instead of
              // leaving it stale until the next request's snapshot.
              st.tokensUsed = estimateContextTokens(st.messages);
              continue;
            }
          }
        }
        pending.push({ call, args });
      }
      drawNow();

      // Pass 2: start every surviving call at once. All tool kinds share one
      // global budget of MAX_PARALLEL_TASKS running tasks - file tools, MCP
      // calls and live shells together; the 17th stacks in the queue and
      // starts as soon as a slot frees, while inference keeps running. A
      // shell job takes its slot itself and holds it from spawn to exit, so
      // the wrapper must not claim a second one for it.
      await Promise.all(
        pending.map(async ({ call, args }) => {
          const exec = async (): Promise<string> => {
            try {
              return isMcpToolName(call.function.name)
                ? await callMcpTool(mcpConns, call.function.name, args)
                : await runTool(
                    call.function.name,
                    args,
                    config,
                    process.cwd(),
                    (job) => onShellBackgrounded(job, st),
                  );
            } catch (error) {
              return `Tool error: ${(error as Error).message}`;
            }
          };
          const output =
            call.function.name === "shell" ? await exec() : await TOOL_SLOTS.run(exec);
          await finishToolCall(call, args, output);
        }),
      );

      if (broke) break;
      // The tool round is complete (every tool result is in the context):
      // queued messages land here, before the next API call.
      drainQueueIntoContext(st);
      steps += 1;
    }

    if (stopReason) info(stopReason);
    else if (config.maxSteps > 0 && steps >= config.maxSteps) info(`Stopped after ${config.maxSteps} steps.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logAction("turn_error", { message });
    debugCall(config, "turn", "error", { message });
    // An interrupted or failed stream still generated tokens: count what
    // arrived, with the measured window as the time base.
    foldRequestSpeed(st, st.outputTokens);
    flushStepEntries();
    if (message.toLowerCase().includes("abort")) {
      debugCall(config, "turn", "partial_discarded", { outputTokens: st.outputTokens });
      info("Generation interrupted.");
    } else {
      addEntry({ kind: "error", text: message });
    }
  } finally {
    flushStepEntries();
    st.streaming = false;
    st.escPending = false;
    st.abort = null;
    st.confirm = null;
    if (speedTarget === st) speedTarget = null;
    stopSpeedWorker();
    drawNow();
    saveCurrentSession(st);
    logAction("session_saved", {
      id: st.session.id,
      name: st.session.name,
      tokens: st.tokensUsed,
      messages: st.messages.length,
    });
    refineSessionTitle(st);
    // A shell result that landed mid-turn but never reached a step boundary
    // (interrupted/failed turn) still belongs in the context. The user queue
    // is left for processQueue, which starts the follow-up turn.
    if (st.pendingShell.length) drainQueueIntoContext(st, true);
    processQueue(st);
  }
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

const USAGE = [
  "cucode - terminal coding agent (Bun + native TypeScript)",
  "",
  "Usage: cucode [options] [prompt]",
  "",
  "Options:",
  "  -r, --resume [id|name|last]  resume a saved session (no id: pick one from a list)",
  "  -h, --help                   show this help and exit",
  "  -v, --version                print the version and exit",
  "  web [port] [--no-open]       serve the browser UI (default port 13370, opens a browser)",
  "",
  "A bare prompt seeds the input box at launch; press Enter to send it.",
  "",
  "Inside cucode, type /help for the full command list.",
  "",
].join("\n");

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

function start(): void {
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
