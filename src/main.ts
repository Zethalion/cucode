#!/usr/bin/env bun
import { createInterface } from "node:readline";
import { appendFileSync, readFileSync, statSync, watchFile } from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import { appVersion, buildInfo, GITHUB_URL } from "./about";
import { detectProviderModel } from "./provider";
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
} from "./plugins/image";
import type { ImageCrop, PixelData } from "./plugins/image";
import { decodeKey } from "./plugins/image";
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
} from "./plugins/graphics";
import type { ImageMode, ProbeResult } from "./plugins/graphics";
import { Worker } from "node:worker_threads";

import { CONFIG_FILE, DEFAULT_MAX_STEPS, DEFAULT_MAX_TOOL_CALLS, DEFAULT_MODEL, compactTriggerTokensFor, configEquals, configFileProblem, loadConfig, projectConfigFile, saveConfig, type Config, type DiffMode } from "./config";
import { config, setConfig } from "./config";
export { config, setConfig } from "./config";
import { ensureBuiltinPluginsActivated, loadPlugins, reloadPlugins, shutdownPlugins } from "./plugins";
import { startProtocolEntrypoint } from "./protocol";
import { invokePluginHook } from "./surfaces";
import { applyProfile, listProfiles, profileById, profileForModel, reconcileProfile, syncReasoningReplay } from "./modelProfiles";
import { clearProviderSelection } from "./providerProfiles";
import { normalizeCucodeMode, type AgentMode, type CucodeMode } from "./mode";
import type { PersonaPickState, PersonaWizardState } from "./plugins/personaProfiles";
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
import { sessionAverage } from "./plugins/speedworker";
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
import { SLASH_COMMANDS, USAGE } from "./helptext";
import { completeSlashCommand, handlePromptKey, handlePromptMouse, navigateHistory, nextWordEnd, previousWordStart } from "./composer";
import { handleMouse, handleShellPickKey, selection, shellPick, setPendingClick, setRmbAnchor, setSelecting, setSelection, thinkPick } from "./input";
import { handleSlash } from "./commands";
import { adjustPopupView, exitJobView, killShellJob, openImageExternally, runningShellJobCount, runningWorkerCount, sendPopupViewToModel, shellJobs, submitPrompt } from "./turn";
import { applySystemPrompt, applySystemPromptAfterReload, flushPendingSaves, logAction, memoryReinjectAfterCompact, precomputePromptBlocks, saveCurrentSession, saveTabLayout, scheduleSaveCurrentSession, showCompactionSummary, state, stripHasContent, tabs } from "./sessions";
import { handleKey } from "./dispatch";
import { acceptFilePopup, acceptSessionPopup, acceptSuggestion, acceptUndoPopup, closeSessionPopup, closeUndoPopup, forkUndoPopup, formatConversationForSummary, moveFilePopup, moveSessionPopup, moveUndoPopup, openUndoPopup, parseSuggestions, performUndo, refreshFilePopup, resumeSession, setFileIndex } from "./pickers";
import { addEntry, bumpTranscript, clearStatusNote, clickRegions, cols, drawInputOnly, drawNow, escHintShown, finishGraphicsProbe, graphicsProbe, maxScrollOffset, popKittyKeyboard, popupBudget, requestRender, resetCursorStyle, rows, screenLines, scrollUp, scrollbarInfo, setEscHintShown, setStatusNote, startGraphicsProbe } from "./render";
import { allToolDefinitions, applyPromptEditor, bumpMenuField, closeMcpOne, closeMemoryManager, connectMcpOne, cycleMenuField, editorLines, editorOffsetAt, handleMemoryKey, handleMenuKey, mcpConns, mcpStatusLine, openMemoryManager, openMenu, openPromptEditor, promptSelection, runMemoryAction } from "./menu";
import { armSpeedTargets, clearSpeedTargetIfOwned, foldRequestSpeed, postSpeedSample, startDeferredStartupDetection, startSpeedWorker, stopSpeedWorker, takeSpeedWorker } from "./telemetry";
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
  flushDebugLogs,
  type DebugChannel,
} from "./debug";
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
  type JumpPopupState,
  type MenuField,
  type MenuState,
  type McpFormState,
  type MemoryManagerState,
  type ModelPopupState,
  type PromptEditorState,
  type PromptLine,
  type ScrollbarInfo,
  type ScreenSelection,
  type SessionPopupState,
  type SlashPopupState,
  type UndoPopupState,
  type SuggestionItem,
  type SuggestionPopupState,
  type TranscriptRender,
} from "./ui";
import { decodeKeys, endsInPartialEscape, type Key } from "./keys";
import type { TurnSample } from "./stats";
import {
  displayWidth,
  nextCluster,
  prevCluster,
  setAmbiguousWide,
  snapToCluster,
  stripControls,
} from "./text";

// CUCODE_TRACE_STDOUT tees every stdout write (timestamped, JSON-escaped) to
// a log file so a stray bell on a real terminal can be pinned to the exact
// write that emitted it. "1" logs to ~/.cucode/stdout-trace.log; any other
// value is taken as the file path. The tee is buffered: frames land dozens of
// times a second, and a synchronous append per write would make the trace
// cost more than the render. Entries queue in memory and drain in one batch
// every ~100ms; cleanup() drains synchronously so the trace survives exit.
const TRACE_STDOUT = process.env.CUCODE_TRACE_STDOUT;
let flushTraceSync: () => void = () => {};
if (TRACE_STDOUT) {
  const tracePath =
    TRACE_STDOUT === "1" ? join(dirname(CONFIG_FILE), "stdout-trace.log") : TRACE_STDOUT;
  const realWrite = process.stdout.write.bind(process.stdout);
  const traceQueue: { ts: string; chunk: string }[] = [];
  let traceTimer: ReturnType<typeof setTimeout> | null = null;
  const drainTrace = (): void => {
    if (traceTimer) {
      clearTimeout(traceTimer);
      traceTimer = null;
    }
    if (!traceQueue.length) return;
    const batch = traceQueue.splice(0, traceQueue.length);
    try {
      appendFileSync(
        tracePath,
        batch.map((entry) => `${entry.ts} ${JSON.stringify(entry.chunk)}\n`).join(""),
        { encoding: "utf8" },
      );
    } catch {
      // a broken trace must never break output
    }
  };
  flushTraceSync = drainTrace;
  process.stdout.write = ((chunk: unknown, ...rest: unknown[]): boolean => {
    try {
      traceQueue.push({ ts: new Date().toISOString(), chunk: String(chunk) });
      if (!traceTimer) {
        traceTimer = setTimeout(() => {
          traceTimer = null;
          drainTrace();
        }, 100);
        traceTimer.unref?.();
      }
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
  /**
   * Answer suffix shown instead of the default `[y/N]`, for prompts with more
   * than two answers (a workspace write ask offers once / always / deny).
   */
  choices?: string;
  /** Pressing `a` runs this before approving: the "always" half of an ask. */
  onAlways?: () => void;
  /** Pressing `d` runs this before refusing: deny all outside writes for this session. */
  onDenyAll?: () => void;
}

/**
 * The ask_user tool's popup: the model's question with numbered choices, the
 * "you decide" row cucode appends last, and the promise the tool executor
 * waits on. Keys are handled in dispatch.ts and the composer stays live
 * underneath the box: text sent with Enter is the person's own answer. A null
 * answer means the box was closed with Esc - the model is told, and the turn
 * stops so the floor is genuinely theirs.
 */
interface AskUserState {
  question: string;
  options: string[];
  index: number;
  resolve: (answer: string | null) => void;
}

// Session auto-naming state (TitleState, from session.ts): "default" = still
// the generated timestamp name, "heuristic" = titled from the first prompt (a
// model call may refine it), "model" = titled by the model, "manual" = user
// renamed it (auto stops).

export interface AppState {
  /** Unique id; keys the transcript render cache so tabs never collide. */
  uid: number;
  /** Agent mode: plan (read-only) or build (read-write); persisted per session. */
  mode: AgentMode;
  /** Top-level surface: the existing coding agent or tool-free persona chat. */
  cucodeMode: CucodeMode;
  /** Active chat persona; null in code mode. */
  persona: string | null;
  /** Show the mode chooser before entering a conversation. */
  startScreen: boolean;
  /** The chooser is covering a session restored from the saved tab layout. */
  startScreenResume: boolean;
  startScreenIndex: number;
  /** Active new-persona wizard, if /nick:<new name> started one. */
  personaWizard: PersonaWizardState | null;
  /** Persona chooser: the stage of the start window that names who answers. */
  personaPick: PersonaPickState | null;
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
   * The text that was in the box when history browsing started. Recalling an
   * entry replaces the box content, so without this the draft a person was
   * typing is simply gone - and the box is left holding an old prompt that
   * Enter then sends a second time. Kept until the draft is sent or replaced;
   * coming back down past the newest entry puts it back.
   */
  draft: string | null;
  /**
   * In-flight slash-command completion cycle: the alphabetically sorted
   * matches from the first Tab and the index currently shown. Consecutive
   * Tabs walk this list and wrap; any edit to the input abandons it.
   */
  slashCycle: { matches: string[]; index: number } | null;
  session: SessionMeta;
  menu: MenuState | null;
  confirm: ConfirmState | null;
  /** Open ask_user popup (the model's question with choices); see AskUserState. */
  askUser: AskUserState | null;
  /**
   * The open (or last closed) ask_user popup was dismissed with Esc instead of
   * answered. A dismissal is the person taking the floor back, so the turn
   * loop stops at the end of the tool round rather than letting the model pick
   * a course and keep working. Cleared when the loop honours it.
   */
  askUserDismissed?: boolean;
  /**
   * Set to the served model id after the user declined the "served model
   * changed" gate at a turn start. Queued prompts stay held until a real
   * prompt acknowledges (or resolves) the swap.
   */
  modelPause: string | null;
  /**
   * The last turn ended without a finished answer: the user interrupted the
   * stream, dismissed an ask_user box with Esc, or a guardrail stopped the
   * loop. With the composer empty, Enter resumes the model from the context
   * already on the wire instead of doing nothing.
   */
  resumePending?: boolean;
  /**
   * Enter was pressed in the empty composer while the stopped turn was still
   * unwinding (e.g. right after Esc dismissed ask_user or interrupted the
   * stream). The resume lands once the turn settles instead of being dropped.
   */
  resumeAfterTurn?: boolean;
  /**
   * Snapshot of the workspace's AGENTS.md / HANDOVER.md content this tab has
   * already ingested (see syncProjectDocs in sessions.ts). An empty string
   * means nothing ingested yet; a mismatch at turn start means the files
   * changed and the current state must ride to the model again.
   */
  projectDocsText?: string;
  filePopup: FilePopupState | null;
  /** Command typeahead shown while the composer contains a `/` token. */
  slashPopup: SlashPopupState | null;
  suggestions: SuggestionPopupState | null;
  /** Expanded image preview shown over the chat; any click or Esc closes it. */
  imagePopup: { path: string; crop: ImageCrop | null; zoom: number; cx: number; cy: number } | null;
  /** Resume-session picker; centered over the chat like the config menu. */
  sessionPopup: SessionPopupState | null;
  /** Saved provider/model picker opened by a bare /model. */
  modelPopup: ModelPopupState | null;
  /** User-message picker opened by /jump. */
  jumpPopup: JumpPopupState | null;
  /** Session stats popup, opened by clicking the status row's ctx segment. */
  statsPopup: boolean;
  /** Full-size view selected by the extended session bar's Stats or Sys tab. */
  /** Core views plus stable ids contributed by session-view plugins. */
  sessionView: string;
  /** Per-request performance samples feeding the stats views (capped ring). */
  turnSamples: TurnSample[];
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
   * The MCP server whose tool switches the config menu is listing, or null for
   * the server list itself. Per-tab, because the menu is per-tab.
   */
  mcpToolsFor: string | null;
  /**
   * The MCP server whose management submenu the config menu is showing, or
   * null when the tab is on the server list (or the tools view). Per-tab,
   * like `mcpToolsFor`.
   */
  mcpManageFor: string | null;
  /**
   * The MCP add/edit form the config menu is showing (transport-aware input
   * rows instead of raw JSON), or null when the tab is on one of its other
   * views. Per-tab, like `mcpToolsFor`.
   */
  mcpForm: McpFormState | null;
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
  /**
   * When the last compaction of this tab could not get notes (0 = the last
   * one worked or there was none). While it is set, the turn loop does not
   * ask the summarizer again: a dead or overflowing summarizer turned every
   * step of a long session into another doomed summary call plus a cut.
   * Cleared at the start of the next turn and by a successful compaction.
   */
  compactFailedAt: number;
  /** First ESC of a double-ESC interrupt pressed in this tab. */
  escPending: boolean;
  /** Background shell results that landed mid-turn; injected at the next
   *  step boundary. Kept out of the user queue so Shift+Up, the queue count,
   *  and the queue strip only ever deal with the user's own messages. */
  pendingShell: string[];
  /**
   * Shell subtask whose output this tab is showing instead of the
   * conversation (clicking the subtask's tab opens it, Esc or clicking a
   * session tab closes it). `jobViewKind` says which registry `jobView`'s id
   * belongs to: shell jobs and subagent workers count separately, so the pane
   * cannot resolve an id by number alone.
   */
  jobView: number | null;
  jobViewKind: "shell" | "worker";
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
  /**
   * Directories the user answered "always" for on this tab, after a write
   * outside the workspace folder. Tab-scoped on purpose: nothing is written to
   * config.json, so closing the tab forgets the grant instead of quietly
   * following the project into the next session.
   */
  outsideGrants: string[];
  /** Deny every outside write for this tab until /outside allow or /outside strict. */
  outsideDeniedAll: boolean;
  /** Outside directories already announced in the chat (reads are free). */
  outsideNoticed: string[];
}

// Seam for moved-out code: reassignment of main's live config binding goes
// through this setter (ESM imports are read-only across modules).

// Live two-way config sync: cucode web (or a hand edit) writing the same
// file is adopted here within two seconds, no restart. Structural comparison
// makes the watch a no-op for our own saves, so the transcript only mentions
// reloads that actually changed something.
let configStamps = new Map<string, number>();

// Watch ticks fire per file; a burst of edits (web save touching several
// layers, editor save + backup swap) should cost one reload, not one per
// tick. Coalesce through one short timer.
let configReloadTimer: ReturnType<typeof setTimeout> | null = null;
let pendingConfigReload: string | null = null;
function scheduleConfigReload(file: string): void {
  pendingConfigReload = file;
  if (configReloadTimer) return;
  configReloadTimer = setTimeout(() => {
    configReloadTimer = null;
    const target = pendingConfigReload;
    pendingConfigReload = null;
    if (target) applyExternalConfigReload(target);
  }, 250);
  configReloadTimer.unref?.();
}

// A reload that lands mid-turn must wait for the prompt snapshot to stop
// mattering, but the watch already stamped the file, so no further tick will
// retry it: park the file and keep poking on a timer until the turn settles.
let pendingReloadWhileStreaming: string | null = null;
let streamingRetryTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleStreamingRetry(file: string): void {
  pendingReloadWhileStreaming = file;
  if (streamingRetryTimer) return;
  streamingRetryTimer = setTimeout(() => {
    streamingRetryTimer = null;
    const target = pendingReloadWhileStreaming;
    if (!target) return;
    if (state.streaming) {
      scheduleStreamingRetry(target);
      return;
    }
    applyExternalConfigReload(target);
  }, 500);
  streamingRetryTimer.unref?.();
}

function applyExternalConfigReload(changedFile: string = CONFIG_FILE): void {
  if (state.streaming) {
    // The prompt snapshot mid-turn is what the provider is answering; defer
    // the reload until the turn settles, then retry on the streaming timer.
    scheduleStreamingRetry(changedFile);
    return;
  }
  pendingReloadWhileStreaming = null;
  const fresh = loadConfig();
  if (configEquals(fresh, config)) return;
  setConfig(fresh);
  // A hand edit or web save can set a profile-bearing model while the slot is
  // undecided; the reload is the moment to bind it (autoBindProfile saves,
  // and the next watch tick sees the files already in agreement).
  autoBindProfile();
  setAmbiguousWide(config.ambiguousWide);
  applyMouseCapture();
  void startDeferredStartupDetection(true);
  setFileIndex(null);
  logAction("config_reload", { configFile: changedFile, source: "disk-watch" });
  // Plugin switches may have changed in the file: reload the registry before
  // rebuilding prompts, then announce the reload through plugin hooks.
  void reloadPlugins(process.cwd())
    .then(() => {
      invokePluginHook("configReload", { state, configFile: changedFile });
      // The memory/skill/tool/profile blocks are config-derived and tab-agnostic:
      // scan once, hand every tab the same precomputed blocks.
      const blocks = precomputePromptBlocks();
      for (const tab of tabs) {
        tab.cucodeMode = normalizeCucodeMode(tab.cucodeMode);
        applySystemPromptAfterReload(tab, blocks);
        tab.enginePrompt = undefined;
        tab.tokensUsed = estimateContextTokens(tab.messages);
        scheduleSaveCurrentSession(tab);
      }
      state.cucodeMode = normalizeCucodeMode(state.cucodeMode);
      info(`Config changed on disk (${changedFile}): reloaded live, all tabs included.`);
      requestRender();
    })
    .catch((error) => info(`Config reload failed: ${(error as Error).message}`));
}
/**
 * Watch every settings layer that exists: the global file and, when this
 * folder carries its own `.cucode/config.json`, that one too (a file created
 * later still starts being seen, because watchFile keeps polling). Both feed
 * the same reload: loadConfig re-reads and re-layers everything.
 */
function startConfigFileWatch(): void {
  const files = [CONFIG_FILE, projectConfigFile()];
  const unique = files.filter((file, index) => files.indexOf(file) === index);
  configStamps = new Map();
  for (const file of unique) {
    try {
      configStamps.set(file, statSync(file).mtimeMs);
    } catch {
      configStamps.set(file, 0);
    }
    watchFile(file, { interval: 2000 }, (curr) => {
      if (curr.mtimeMs === configStamps.get(file)) return;
      configStamps.set(file, curr.mtimeMs);
      applyExternalConfigReload(file);
    });
  }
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




// Blink phase of the emulated overwrite cursor (the real terminal cursor
// is hidden in that mode, so the ▒ block blinks on a timer instead).
export let cursorBlinkOn = true;
// Seam for the dispatcher: the overwrite toggle in dispatch.ts flips this
// main-owned blink phase through this setter.
export function setCursorBlink(next: boolean): void { cursorBlinkOn = next; }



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
// Held stdin tail when an escape sequence straddles chunk boundaries: a lone
// trailing ESC, or an ESC[ whose final byte has not arrived yet. Decoding the
// fragment eagerly reads as a spurious Esc plus literal "[C" characters - the
// config menu closes mid-arrow and the leaked bytes land in the composer. The
// tail waits 25ms for its continuation (same seam as crFrag); a genuine lone
// Esc press lands as one keypress 25ms late, a delay on that key only.
let escFrag = "";
let escFragTimer: ReturnType<typeof setTimeout> | null = null;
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
 * Bind the profile matching the configured model, but only while no profile
 * decision has been recorded (modelProfileId empty). Closes the gap where a
 * config already carrying a profile-bearing id never passed through the
 * adopt path, so its card sampling and limits stayed inactive. Called at
 * startup, on every successful provider probe, and after a settings reload;
 * announces and saves only when it actually changed something. The first pass
 * is the reasoning-replay heal (see modelProfiles.syncReasoningReplay): the
 * knob follows the connected model, and a stale value costs every turn a full
 * re-read.
 */
function autoBindProfile(): void {
  // Reasoning replay follows the connected model, and a stale
  // `reasoningInContext: false` - the DS4-family setting, carried forward by
  // the config after the model changed - costs every later turn a re-read of
  // the whole previous thinking reply. Heal it before the first request.
  const replayBefore = config.reasoningInContext;
  if (syncReasoningReplay(config)) {
    saveConfig(config);
    debugCall(config, "config", "reasoning_replay_synced", {
      before: replayBefore,
      after: config.reasoningInContext,
      model: config.model,
      profile: config.modelProfileId || null,
    });
    info(
      `Reasoning replay ${config.reasoningInContext ? "include" : "exclude"} set for the connected ` +
        `model "${config.model}"${config.modelProfileId ? ` (profile "${config.modelProfileId}")` : ""}; ` +
        `it was "${replayBefore ? "include" : "exclude"}". /config thinking adjusts it.`,
    );
  }
  const profile = reconcileProfile(config);
  if (!profile) return;
  saveConfig(config);
  applySystemPrompt(state, true);
  info(
    `Model profile "${profile.id}" auto-bound to model "${config.model}": its ` +
      "sampling, limits, and guidance are active (edit any knob afterwards - it " +
      "stays yours; /profile none opts out).",
  );
}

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
    clearProviderSelection(config);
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

  // Drain debounced writes before anything reads or replaces the files:
  // scheduled tab saves land now, and the exit path clears their timer.
  flushPendingSaves();

  // Retire this instance from the PID registry other windows consult.
  unregisterInstancePid();

  // Every open tab's conversation is persisted on exit, not just the active
  // one, and the folder's tab strip is recorded so the next start here reopens
  // exactly these sessions (see restoreTabLayout).
  for (const t of tabs) saveCurrentSession(t);
  // A chooser that was never answered restored nothing, so the strip in memory
  // is the empty tab the user left behind: writing it now would replace this
  // folder's saved tabs with nothing. Only a strip that actually holds a
  // conversation rewrites the layout — this also covers /quit typed over the
  // chooser, where dispatch clears startScreen before the command runs.
  if (stripHasContent()) saveTabLayout();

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
  // Bracketed paste off, mouse off, cursor shown with its shape and color
  // returned: one write, so the terminal never sees a half-reset state and
  // the shell prompt inherits a fully plain screen.
  process.stdout.write(
    "\x1b[?2004l\x1b[?1006l\x1b[?1002l\x1b[?1000l\x1b[?25h\x1b[0 q\x1b]112\x07",
  );
  graphicsCleanup();
  if (useAltScreen) {
    process.stdout.write("\x1b[?1049l");
    dumpTranscript();
  }
  // Last acts: drain the buffered debug/action log lines and the stdout trace
  // so an exit never loses events that already happened.
  flushDebugLogs();
  flushTraceSync();
}

/**
 * Reprint the whole transcript on the main screen after leaving the alternate
 * screen. Without this the conversation vanishes on exit and the shell prompt
 * reappears where it was; with it the transcript stays visible and the shell
 * draws its command line at the bottom, right below the last line.
 */
function dumpTranscript(): void {
  try {
    // No save here: cleanup() has already flushed every tab's record (and
    // every pending debounced save) before leaving the alternate screen.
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
  shutdownPlugins(state);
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
      if (escFrag) {
        text = escFrag + text;
        escFrag = "";
        if (escFragTimer) {
          clearTimeout(escFragTimer);
          escFragTimer = null;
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

      // An escape sequence cut by the chunk boundary: hold its tail so the next
      // chunk completes it instead of decoding a fake Esc + literal brackets.
      const escTail = endsInPartialEscape(text);
      if (escTail !== null) {
        escFrag = escTail;
        text = text.slice(0, text.length - escTail.length);
        escFragTimer = setTimeout(() => {
          // No continuation arrived: it was a real lone Esc (or a truncated
          // sequence someone stopped typing); flush the held tail as keys.
          escFragTimer = null;
          if (escFrag) {
            for (const key of decodeKeys(escFrag)) handleKey(key);
            escFrag = "";
          }
        }, 25);
        escFragTimer.unref?.();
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
 * One argv pass answering all three startup questions.
 *
 * `cucode --resume <id|name|last>` (or `--resume=<id>`, or the short form
 * `-r`) resumes a saved session at startup, mirroring the /resume slash
 * command. The id printed by the exit footer is exactly what this flag
 * expects. With no id — bare `--resume` / `-r`, or one followed by another
 * flag — a picker popup opens over the chat listing the most recently
 * updated sessions. The sessions dir is global (shared across projects and
 * smoke tests), so silently resuming the single newest snapshot often lands
 * on a mock test session instead of the one the user meant.
 *
 * `cucode "fix the build"` seeds the input box at startup. Every argv token
 * that is not a flag — and not consumed as the value of --resume — is joined
 * with spaces and placed in the box, ready for the user to review and press
 * Enter. Nothing is sent automatically.
 *
 * Flags cucode does not know about are reported at startup and then ignored,
 * each with a "did you mean" hint when a known flag is one or two keystrokes
 * away, so a typo like `--resum` does not silently drop the user into a
 * fresh session.
 */
interface StartupArgs {
  /** null: flag absent; "": flag without an id (opens the picker). */
  resumeArg: string | null;
  seedPrompt: string | null;
  unknownFlags: string[];
}

function parseStartupArgs(argv: string[]): StartupArgs {
  let resumeArg: string | null = null;
  const parts: string[] = [];
  const unknownFlags: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--resume" || arg === "-r") {
      const next = argv[i + 1];
      const hasValue = Boolean(next) && !next.startsWith("-");
      if (resumeArg === null) resumeArg = hasValue ? next : "";
      if (hasValue) i += 1; // consumed as the resume id, never a seed prompt
      continue;
    }
    if (arg.startsWith("--resume=") || arg.startsWith("-r=")) {
      if (resumeArg === null) resumeArg = arg.slice(arg.indexOf("=") + 1);
      continue;
    }
    if (!arg.startsWith("-")) {
      parts.push(arg);
      continue;
    }
    const name = arg.split("=")[0].toLowerCase();
    if (KNOWN_FLAGS.includes(name)) continue;
    const suggestion = KNOWN_FLAGS
      .map((flag) => ({ flag, distance: flagDistance(name, flag) }))
      .filter((c) => c.distance <= 2)
      .sort((a, b) => a.distance - b.distance)[0];
    unknownFlags.push(suggestion ? `${arg} (did you mean ${suggestion.flag}?)` : arg);
  }
  return { resumeArg, seedPrompt: parts.length ? parts.join(" ") : null, unknownFlags };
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


export async function start(): Promise<void> {
  if (hasHelpFlag()) {
    // Plain stdout, before any terminal setup: the usage text stays readable
    // in scrollback and the shell prompt lands right below it.
    process.stdout.write(USAGE + "\n");
    setTimeout(() => process.exit(0), 150);
    return;
  }

  // `cucode web`: same config, same sessions, same palette, over HTTP. 
  // Opens the system browser straight at the app unless --no-open says otherwise.
  // Config gate: a config.json that will not parse stops everything here
  // and stops meaningfully: plain stderr stays readable in scrollback,
  // no terminal setup has run yet, and nothing has touched the provider
  // (the model-detection request that usually opens a connection lives
  // further down). --help above keeps working: diagnostics out of a
  // broken install must not need a working config file.
  const configProblem = configFileProblem();
  if (configProblem && !hasHelpFlag() && !hasVersionFlag()) {
    process.stderr.write(configProblem.report + "\n");
    process.exit(1);
  }

  // Print and exit before plugins load or any TUI frame is drawn, so
  // --version/-v really skips the terminal setup (and never races drawNow).
  if (hasVersionFlag()) {
    process.stdout.write(`cucode ${appVersion()}\n`);
    setTimeout(() => process.exit(0), 150);
    return;
  }

  // Bind a matching profile before the first request whenever no decision has
  // been recorded: a config that already carries a profile-bearing model id
  // (hand-set, or finalized before the profile existed) otherwise runs with
  // generic sampling forever, since the adopt path never fires for it.
  // ACP owns stdout from process start; the TUI profile notice would otherwise
  // render a frame before the first JSON-RPC response.
  const protocolMode = process.argv[2];
  if (protocolMode !== "acp") autoBindProfile();
  ensureBuiltinPluginsActivated();
  // Protocol entrypoints are resolved only after external plugins have had a
  // chance to register theirs. No terminal frame is drawn before this point.
  try {
    await loadPlugins(process.cwd());
  } catch (error) {
    info(`Plugin load failed: ${(error as Error).message}`);
  }
  // Built-in and external contributions may have added prompt sections after
  // the initial session state was created. Rebuild before the first frame.
  const pluginPromptBlocks = precomputePromptBlocks();
  for (const tab of tabs) {
    tab.cucodeMode = normalizeCucodeMode(tab.cucodeMode);
    applySystemPrompt(tab, true, pluginPromptBlocks);
  }
  state.cucodeMode = normalizeCucodeMode(state.cucodeMode);
  if (protocolMode) {
    const started = await startProtocolEntrypoint(protocolMode, {
      config,
      cwd: process.cwd(),
      args: process.argv.slice(3),
    });
    if (started) return;
  }

  // By here the config file is known loadable: the check above covers the
  // web and TUI entries, and only --help/--version skip it - diagnostics
  // out of a broken install must not need a working config.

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

  // Tabs are per folder AND per surface: code and chat are different kinds of
  // session, so nothing is restored before the mode is chosen. The chooser asks
  // first, and whichever surface you pick loads the tabs this folder had open
  // in it. An explicit --resume is a deliberate choice and picks its own
  // starting session instead.
  const startup = parseStartupArgs(process.argv.slice(2));
  if (startup.resumeArg === null) {
    state.startScreen = true;
    state.startScreenResume = false;
  } else {
    // An explicit --resume picks its own starting session, so the mode
    // chooser must not cover it.
    state.startScreen = false;
    state.startScreenResume = false;
  }

  logAction("session_start", {
    id: state.session.id,
    name: state.session.name,
  });

  if (useAltScreen) process.stdout.write("\x1b[?1049h\x1b[?25h");
  applyMouseCapture();
  if (startup.unknownFlags.length) {
    info(
      `Ignoring unknown flag${startup.unknownFlags.length > 1 ? "s" : ""}: ` +
        `${startup.unknownFlags.join(", ")}. Known: --resume [id], -r, --help, -h, --version, -v.`,
    );
  }
  if (startup.resumeArg !== null) resumeSession(startup.resumeArg);
  if (startup.seedPrompt !== null) {
    state.startScreen = false;
    state.startScreenResume = false;
    state.input = startup.seedPrompt;
    state.cursor = startup.seedPrompt.length;
  }
  attachInput();
  startGraphicsProbe();
  invokePluginHook("startup", { state, config });
  // Provider detection is deferred until the first completed user turn. In
  // particular, local capacity probing spends completion requests, and launch
  // must only paint the chooser without starting a model exchange.
  // Enabled MCP servers connect in the background: their tools join the
  // model's list as soon as the handshake lands, never blocking startup.
  drawNow();

  // Animated status spinner: while a turn is streaming or background shell
  // jobs are running, redraw on a slow tick so the braille frame advances.
  // The render cache makes each tick a single-row update; unref keeps the
  // timer from holding the process open.
  const spinnerTick = setInterval(() => {
    if (state.streaming || state.compacting || runningShellJobCount() > 0 || runningWorkerCount() > 0) drawNow();
  }, 150);
  spinnerTick.unref?.();

  // Overwrite-mode cursor blink: the real terminal cursor is hidden, so the
  // ▒ block in the input box toggles on a classic 500ms half-period. The
  // render diff turns each flip into a single-row update.
  const cursorBlinkTick = setInterval(() => {
    if (!state.overwrite) return;
    if (state.menu || state.sessionPopup || state.modelPopup || state.jumpPopup || state.undoPopup || state.memoryPopup || state.confirm || state.askUser || state.imagePopup || shellPick || thinkPick) return;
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

// The entry call: importing main (the session hub's other half, or any test
// pulling the graph) must not boot the app - web.ts guards its entry the
// same way. Direct runs (bun src/main.ts, the .bat launchers, the smokes'
// subprocesses) keep booting exactly as before.
if (import.meta.main) {
  void start().catch((error) => {
    process.stderr.write(`cucode: ${(error as Error)?.message ?? String(error)}\n`);
    process.exit(1);
  });
}
