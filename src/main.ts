#!/usr/bin/env bun
import { createInterface } from "node:readline";

import { CONFIG_FILE, loadConfig, saveConfig, type Config } from "./config";
import { TOOL_DEFINITIONS, readFileForPrompt, runTool } from "./tools";
import { estimateContextTokens, estimateTokens, streamChat, type ChatMessage } from "./api";
import { isDangerousCommand } from "./shell";
import { redactSecrets } from "./redact";
import { collectWorkspaceFiles, matchWorkspaceFiles } from "./filematches";
import {
  appendSessionLog,
  createSession,
  findSessions,
  readAllSessions,
  saveSession,
  sessionFilePath,
  sessionLogLines,
  sessionLogPath,
  type SessionMeta,
  type SessionRecord,
} from "./session";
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
  filePopupHeight,
  renderInputBox,
  renderScreen,
  renderTranscript,
  rowUpdate,
  type ClickRegion,
  type Entry,
  type FilePopupState,
  type MenuField,
  type MenuState,
  type ScrollbarInfo,
} from "./ui";
import { decodeKeys, type Key } from "./keys";

const SLASH_COMMANDS = [
  "help",
  "quit",
  "exit",
  "clear",
  "config",
  "reload",
  "menu",
  "model",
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
  "status",
  "tools",
];

interface ConfirmState {
  prompt: string;
  resolve: (approved: boolean) => void;
}

interface AppState {
  entries: Entry[];
  messages: ChatMessage[];
  tokensUsed: number;
  speed: number | null;
  streaming: boolean;
  scrollOffset: number;
  queue: string[];
  input: string;
  cursor: number;
  history: string[];
  historyIndex: number;
  session: SessionMeta;
  menu: MenuState | null;
  confirm: ConfirmState | null;
  filePopup: FilePopupState | null;
  abort: AbortController | null;
  firstTokenAt: number | null;
  outputTokens: number;
}

let config: Config = loadConfig();

const state: AppState = {
  entries: [],
  messages: [{ role: "system", content: config.systemPrompt }],
  tokensUsed: 0,
  speed: null,
  streaming: false,
  scrollOffset: 0,
  queue: [],
  input: "",
  cursor: 0,
  history: [],
  historyIndex: 0,
  session: createSession(),
  menu: null,
  confirm: null,
  filePopup: null,
  abort: null,
  firstTokenAt: null,
  outputTokens: 0,
};

state.tokensUsed = estimateContextTokens(state.messages);
setMemorySource(state.session.name);
applySystemPrompt();
let compacting = false;
let escPending = false;
let fileIndex: string[] | null = null;

const FILE_POPUP_LIMIT = 10;

function logAction(event: string, data?: unknown): void {
  actionCall(event, data);
  appendSessionLog(state.session.id, event, data);
}

/**
 * The system prompt is the config prompt plus the cross-session memory block. Memory lives
 * in sqlite, so the prompt has to be rebuilt whenever the store or the config changes.
 */
function systemPromptText(): string {
  if (!config.memoryEnabled) return config.systemPrompt;
  const block = renderMemoryBlock(config.memoryMaxChars);
  return block ? `${config.systemPrompt}\n\n${block}` : config.systemPrompt;
}

function applySystemPrompt(): void {
  state.messages[0] = { role: "system", content: systemPromptText() };
  state.tokensUsed = estimateContextTokens(state.messages);
}

/** Shared tail for every memory mutation: refresh the prompt, log it, tell the user. */
function memoryChanged(summary: string, detail?: unknown): void {
  applySystemPrompt();
  saveCurrentSession();
  logAction("memory_change", { change: summary, detail });
  debugCall(config, "memory", "change", { change: summary, detail });
}

function saveCurrentSession(): void {
  const updatedAt = new Date().toISOString();
  const record: SessionRecord = {
    id: state.session.id,
    name: state.session.name,
    createdAt: state.session.createdAt,
    updatedAt,
    model: config.model,
    providerUrl: config.providerUrl,
    tokensUsed: state.tokensUsed,
    messages: state.messages,
    entries: state.entries,
    history: state.history,
    queue: state.queue,
  };

  state.session.updatedAt = updatedAt;
  saveSession(record);
}

function restoreSession(record: SessionRecord): void {
  state.session = {
    id: record.id,
    name: record.name,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };

  state.messages = record.messages.length
    ? record.messages
    : [{ role: "system", content: config.systemPrompt }];
  // The saved system message is a snapshot; memory may have moved on since it was written.
  state.messages[0] = { role: "system", content: systemPromptText() };
  setMemorySource(record.name);
  state.entries = record.entries;
  state.history = record.history;
  state.queue = record.queue;
  state.tokensUsed = record.tokensUsed || estimateContextTokens(state.messages);
  state.speed = null;
  state.streaming = false;
  state.scrollOffset = 0;
  state.historyIndex = state.history.length;
  state.filePopup = null;
  state.confirm = null;
  state.abort = null;
  compacting = false;
}

function startNewSession(name?: string): void {
  if (state.streaming || compacting) {
    info("Wait for the current turn to finish before starting a new session.");
    return;
  }

  state.session = createSession(name);
  state.messages = [{ role: "system", content: systemPromptText() }];
  setMemorySource(state.session.name);
  state.entries = [];
  state.history = [];
  state.historyIndex = 0;
  state.queue = [];
  state.tokensUsed = estimateContextTokens(state.messages);
  state.speed = null;
  state.scrollOffset = 0;
  state.filePopup = null;
  state.confirm = null;
  state.abort = null;
  compacting = false;

  saveCurrentSession();
  logAction("session_start", { id: state.session.id, name: state.session.name });
  info(`New session ${state.session.name} (${state.session.id}).`);
  drawNow();
}

function resumeSession(arg: string): void {
  if (state.streaming || compacting) {
    info("Wait for the current turn to finish before resuming a session.");
    return;
  }

  const sessions = readAllSessions();
  if (sessions.length === 0) {
    info("No saved sessions found.");
    return;
  }

  let chosen: SessionRecord | undefined;

  if (!arg || arg.toLowerCase() === "last") {
    chosen = sessions[0];
  } else {
    const matches = findSessions(arg, sessions);
    if (matches.length === 0) {
      info(`No session matching "${arg}". Use /sessions.`);
      return;
    }
    if (matches.length > 1) {
      info(
        "Multiple sessions match:\n" +
          matches
            .slice(0, 10)
            .map((session) => `  ${session.id}  ${session.name}`)
            .join("\n"),
      );
      return;
    }
    chosen = matches[0];
  }

  if (!chosen) {
    info("No session selected.");
    return;
  }

  restoreSession(chosen);
  saveCurrentSession();
  logAction("session_resume", { id: chosen.id, name: chosen.name });
  info(`Resumed session ${chosen.name} (${chosen.id}).`);
  drawNow();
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

async function compactMessages(messages: ChatMessage[], config: Config): Promise<ChatMessage[]> {
  if (messages.length <= 1) return messages;

  const keepTokens = Math.max(1, config.compactKeepTokens);
  const start = selectKeepStart(messages, keepTokens);

  if (start <= 1) {
    debugCall(config, "compaction", "skip", { keepTokens, start });
    return messages;
  }

  const older = messages.slice(1, start);
  if (older.length === 0) {
    debugCall(config, "compaction", "skip", { keepTokens, start });
    return messages;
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
    const triggerTokens = Math.max(
      1,
      Math.floor((config.maxContext * config.compactTriggerPercent) / 100) - config.contextReserve,
    );
    debugCall(config, "compaction", "fallback", { olderMessages: older.length });
    return dropOldestMessages(messages, triggerTokens);
  }

  const originalSystem = messages[0];

  return [
    originalSystem,
    {
      role: "system",
      content: `Earlier conversation summary:\n${summary}`,
    },
    ...messages.slice(start),
  ];
}

function compactionTriggerTokens(cfg: Config): number {
  const percentTokens = Math.floor((cfg.maxContext * cfg.compactTriggerPercent) / 100);
  return Math.max(1, Math.min(percentTokens, cfg.maxContext - cfg.contextReserve));
}

async function compactNow(): Promise<void> {
  if (compacting) {
    info("Compaction is already in progress.");
    return;
  }
  if (state.streaming) {
    info("Wait for the current reply to finish before compacting.");
    return;
  }

  const before = estimateContextTokens(state.messages);
  compacting = true;
  logAction("compact_manual_start", { before });
  debugCall(config, "compaction", "manual_start", { before });
  info("Compacting conversation...");

  try {
    state.messages = await compactMessages(state.messages, config);
    state.tokensUsed = estimateContextTokens(state.messages);
    logAction("compact_manual_end", {
      before,
      after: state.tokensUsed,
    });
    debugCall(config, "compaction", "manual_end", {
      before,
      after: state.tokensUsed,
    });
    info(
      `Compaction complete: ${before.toLocaleString("en-US")} -> ` +
        `${state.tokensUsed.toLocaleString("en-US")} tokens.`,
    );
  } catch (error) {
    logAction("compact_manual_error", {
      message: (error as Error).message,
    });
    debugCall(config, "compaction", "manual_error", {
      message: (error as Error).message,
    });
    info(`Compaction failed: ${(error as Error).message}`);
  } finally {
    compacting = false;
    saveCurrentSession();
    drawNow();
  }
}

let rawMode = false;
let useAltScreen = Boolean((process.stdout as any).isTTY);
let cleaned = false;
let renderTimer: ReturnType<typeof setTimeout> | null = null;
let lastLines: string[] = [];
let lastRows = 0;
let lastCols = 0;
let lastTranscriptLength = 0;
let clickRegions: ClickRegion[] = [];
let scrollbarInfo: ScrollbarInfo | null = null;

function cols(): number {
  return Math.max(20, Number(process.stdout.columns) || Number(process.env.COLUMNS) || 100);
}

function rows(): number {
  return Math.max(8, Number(process.stdout.rows) || Number(process.env.LINES) || 30);
}

function maxScrollOffset(): number {
  const transcript = renderTranscript(state.entries, cols(), config);
  const popupHeight = filePopupHeight(state.filePopup, cols(), rows());
  const inputBox = state.confirm
    ? renderInputBox(
        `? ${state.confirm.prompt} [y/N] `,
        `? ${state.confirm.prompt} [y/N] `.length,
        cols(),
        rows(),
        "",
      )
    : renderInputBox(state.input, state.cursor, cols(), rows());
  const area = Math.max(0, rows() - 2 - popupHeight - inputBox.lines.length);
  return Math.max(0, transcript.length - area);
}

function drawNow(): void {
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }

  const c = cols();
  const r = rows();

  const transcript = renderTranscript(state.entries, c, config);
  const transcriptLength = transcript.length;
  if (state.scrollOffset > 0 && transcriptLength > lastTranscriptLength) {
    state.scrollOffset += transcriptLength - lastTranscriptLength;
  }
  lastTranscriptLength = transcriptLength;

  const screen = renderScreen({
    cols: c,
    rows: r,
    config,
    entries: state.entries,
    input: state.input,
    cursor: state.cursor,
    menu: state.menu,
    speed: state.speed,
    usedTokens: state.tokensUsed,
    streaming: state.streaming,
    scrollOffset: state.scrollOffset,
    queueCount: state.queue.length,
    confirm: state.confirm?.prompt ?? null,
    filePopup: state.filePopup,
  });

  clickRegions = screen.clickRegions;
  scrollbarInfo = screen.scrollbar;
  const lines = screen.lines;

  if (lastRows !== r || lastCols !== c || lastLines.length !== lines.length) {
    const chunks = ["\x1b[H\x1b[2J"];
    for (let i = 0; i < lines.length; i += 1) chunks.push(rowUpdate(i + 1, lines[i]));
    process.stdout.write(chunks.join(""));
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
    if (chunks.length) process.stdout.write(chunks.join(""));
  }

  process.stdout.write(`\x1b[${screen.cursorRow};${screen.cursorCol}H`);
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

function info(text: string): void {
  state.entries.push({ kind: "info", text });
  drawNow();
}

function openMenu(): void {
  state.menu = {
    open: true,
    fields: [
      { key: "providerUrl", label: "Provider URL", value: config.providerUrl },
      { key: "apiKey", label: "API key", value: config.apiKey },
      { key: "model", label: "Model", value: config.model },
      { key: "maxContext", label: "Max context", value: String(config.maxContext) },
      {
        key: "reasoningInContext",
        label: "Reasoning ctx",
        value: config.reasoningInContext ? "include" : "exclude",
      },
      { key: "shellMode", label: "Shell mode", value: config.shellMode },
      {
        key: "compactTriggerPercent",
        label: "Compact trigger",
        value: String(config.compactTriggerPercent),
      },
      {
        key: "compactKeepTokens",
        label: "Compact keep",
        value: String(config.compactKeepTokens),
      },
      {
        key: "compactInstructions",
        label: "Compact instr",
        value: config.compactInstructions,
      },
      {
        key: "memoryEnabled",
        label: "Memory inject",
        value: config.memoryEnabled ? "on" : "off",
      },
      {
        key: "memoryMaxChars",
        label: "Memory chars",
        value: String(config.memoryMaxChars),
      },
    ],
    index: 0,
    notice: "",
  };
  drawNow();
}

function currentField(): MenuField | undefined {
  return state.menu?.fields[state.menu.index];
}

function saveMenu(): void {
  const menu = state.menu;
  if (!menu) return;

  const get = (key: MenuField["key"]): string => {
    const field = menu.fields.find((f) => f.key === key);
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

  config.providerUrl = providerUrl;
  config.model = model;
  config.apiKey = apiKey;
  config.maxContext = maxContext;
  config.reasoningInContext = reasoningValue === "include";
  config.shellMode = shellModeValue;
  config.compactTriggerPercent = compactTrigger;
  config.compactKeepTokens = compactKeep;
  config.compactInstructions = compactInstructions;
  config.memoryEnabled = memoryValue === "on";
  config.memoryMaxChars = memoryMaxChars;
  saveConfig(config);
  applySystemPrompt();
  state.tokensUsed = estimateContextTokens(state.messages);

  state.menu = null;
  info(`Config saved to ${CONFIG_FILE}`);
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

  if (key.kind === "tab" || key.kind === "down") {
    menu.index = (menu.index + 1) % menu.fields.length;
    menu.notice = "";
    drawNow();
    return;
  }

  if (key.kind === "up") {
    menu.index = (menu.index - 1 + menu.fields.length) % menu.fields.length;
    menu.notice = "";
    drawNow();
    return;
  }

  const field = currentField();
  if (!field) return;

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

  if (rawMode) {
    try {
      (process.stdin as any).setRawMode(false);
    } catch {
      // ignore
    }
  }

  process.stdout.write("\x1b[?1006l\x1b[?1000l");
  process.stdout.write("\x1b[?25h");
  if (useAltScreen) process.stdout.write("\x1b[?1049l");
}

function quit(code = 0): void {
  cleanup();
  process.exit(code);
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

function completeSlashCommand(): void {
  if (!state.input.startsWith("/")) return;

  const typed = state.input.slice(1);
  if (typed.includes(" ")) return;

  const matches = SLASH_COMMANDS.filter((name) => name.startsWith(typed));
  if (!matches.length) {
    info("No matching slash command.");
    return;
  }

  let next: string;
  if (typed === "") {
    next = matches[0];
  } else {
    const exact = matches.indexOf(typed);
    next = exact === -1 ? matches[0] : matches[(exact + 1) % matches.length];
  }

  state.input = `/${next}`;
  state.cursor = state.input.length;
  drawInputOnly();
}

function navigateHistory(direction: -1 | 1): void {
  if (state.history.length === 0) return;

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

function handleMouse(key: { kind: "mouse"; button: number; x: number; y: number; press: boolean }): void {
  if (!key.press) return;

  // Standard xterm wheel events use button 64 (up) and 65 (down). Some
  // terminals report 66 for wheel down as well; button 3 is a release and
  // must not be treated as a wheel-down press.
  if (key.button === 64) {
    state.scrollOffset = Math.min(maxScrollOffset(), state.scrollOffset + 1);
    drawNow();
    return;
  }
  if (key.button === 65 || key.button === 66) {
    state.scrollOffset = Math.max(0, state.scrollOffset - 1);
    drawNow();
    return;
  }

  // Left mouse button press toggles file-read boxes.
  if (key.button !== 0) return;

  // Left click on the transcript scrollbar column jumps the view.
  const sb = scrollbarInfo;
  if (sb && key.x === sb.col && key.y >= sb.top && key.y < sb.top + sb.height) {
    const row = key.y - sb.top;
    const maxStart = Math.max(0, sb.total - sb.area);
    const newStart = Math.min(maxStart, Math.max(0, sb.start + (row - sb.thumbTop)));
    state.scrollOffset = Math.min(maxScrollOffset(), Math.max(0, sb.total - sb.area - newStart));
    drawNow();
    return;
  }

  const region = clickRegions.find(
    (candidate) => key.y >= candidate.start && key.y <= candidate.end,
  );
  if (!region) return;

  const entry = state.entries[region.entryIndex];
  if (!entry?.fileRead) return;

  entry.collapsed = !(entry.collapsed ?? true);
  logAction("file_read_toggle", {
    entryIndex: region.entryIndex,
    collapsed: entry.collapsed,
  });
  drawNow();
}

function handleKey(key: Key): void {
  if (key.kind !== "esc") escPending = false;

  if (key.kind === "mouse") {
    handleMouse(key);
    return;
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

    if (key.kind === "enter" || key.kind === "esc") {
      state.confirm = null;
      pending.resolve(false);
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

  if (state.menu) {
    handleMenuKey(key);
    return;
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

  if (key.kind === "esc") {
    if (state.streaming) {
      // First ESC arms the interrupt, second consecutive ESC aborts the
      // reply. When the stream stops, a single ESC opens the config menu.
      if (escPending) {
        escPending = false;
        state.abort?.abort();
        info("Interrupting generation.");
      } else {
        escPending = true;
        info("Press ESC again to interrupt.");
        drawNow();
      }
      return;
    }
    if (compacting) {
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
      state.input = state.input.slice(0, state.cursor - 1) + state.input.slice(state.cursor);
      state.cursor -= 1;
    }
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "delete") {
    if (state.cursor < state.input.length) {
      state.input = state.input.slice(0, state.cursor) + state.input.slice(state.cursor + 1);
    }
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "char") {
    state.input = state.input.slice(0, state.cursor) + key.ch + state.input.slice(state.cursor);
    state.cursor += key.ch.length;
    refreshFilePopup(key.ch === "@");
    drawInputOnly();
    return;
  }

  if (key.kind === "left") {
    state.cursor = Math.max(0, state.cursor - 1);
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "right") {
    state.cursor = Math.min(state.input.length, state.cursor + 1);
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "ctrl-left") {
    state.cursor = previousWordStart(state.input, state.cursor);
    refreshFilePopup(false);
    drawInputOnly();
    return;
  }

  if (key.kind === "ctrl-right") {
    state.cursor = nextWordEnd(state.input, state.cursor);
    refreshFilePopup(false);
    drawInputOnly();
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
    state.scrollOffset = Math.min(maxScrollOffset(), state.scrollOffset + (rows() - 3));
    drawNow();
    return;
  }

  if (key.kind === "pagedown") {
    state.scrollOffset = Math.max(0, state.scrollOffset - (rows() - 3));
    drawNow();
    return;
  }

  if (key.kind === "home") {
    state.scrollOffset = maxScrollOffset();
    drawNow();
    return;
  }

  if (key.kind === "end") {
    state.scrollOffset = 0;
    drawNow();
    return;
  }

  // Left/right/up/down/ctrl-left/ctrl-right are handled above.
}

function submit(): void {
  const line = state.input;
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

  if (state.streaming || compacting) {
    const prompt = line.trim();
    state.queue.push(prompt);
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
    info(`Queued message (${state.queue.length} pending).`);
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
  state.input = message;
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
          "  /model <name>      set the model",
          "  /url <url>         set the provider base URL",
          "  /key <key|clear>   set or clear the API key",
          "  /shell <bash|pwsh> set the tool shell",
          "  /maxctx <n>        set the maximum context size",
          "  /reasoning include|exclude  include or exclude reasoning in context",
          "  /think show|hide    show or hide reasoning in the transcript",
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
          "  /queue [recover|clear]  show, recover, or clear queued messages",
          "  /sessions           list saved sessions",
          "  /resume [id|name|last]  resume a saved session (default last)",
          "  /new [name]         start a new session",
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
          "Tab completes the current / command.",
          "Backspace deletes left of the cursor; Delete deletes right of the cursor.",
          "Keys: ESC config · ESC ESC interrupt stream · Enter send/queue · ←/→ cursor · Ctrl+←/→ words · ↑/↓ history · PgUp/PgDn scroll · Home/End top/bottom · mouse wheel scroll · Ctrl-R recover queued · Ctrl-C interrupt/quit · Ctrl-D quit",
        ].join("\n"),
      );
      return;

    case "quit":
    case "exit":
      quit(0);
      return;

    case "clear":
      state.messages = [{ role: "system", content: systemPromptText() }];
      state.entries = [];
      state.tokensUsed = estimateContextTokens(state.messages);
      state.speed = null;
      state.scrollOffset = 0;
      state.queue = [];
      saveCurrentSession();
      logAction("session_clear", {
        id: state.session.id,
        name: state.session.name,
      });
      info("Conversation cleared.");
      return;

    case "config":
    case "menu":
      openMenu();
      return;

    case "reload": {
      config = loadConfig();
      applySystemPrompt();
      state.tokensUsed = estimateContextTokens(state.messages);
      state.menu = null;
      state.filePopup = null;
      state.confirm = null;
      if (!state.streaming) state.speed = null;
      fileIndex = null;
      saveCurrentSession();
      logAction("config_reload", { configFile: CONFIG_FILE });
      info("Reloaded config and settings from disk/environment. Session kept alive.");
      return;
    }

    case "model":
      if (!rest) {
        info(`Current model: ${config.model}`);
      } else {
        config.model = rest;
        saveConfig(config);
        info(`Model set to ${config.model}`);
      }
      return;

    case "url":
      if (!rest) {
        info(`Current provider URL: ${config.providerUrl}`);
      } else {
        config.providerUrl = rest;
        saveConfig(config);
        info(`Provider URL set to ${config.providerUrl}`);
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
        info(`Current max steps: ${config.maxSteps}`);
      } else {
        const n = parsePositiveInt(rest);
        if (n === null) info("Max steps must be a positive integer.");
        else {
          config.maxSteps = n;
          saveConfig(config);
          info(`Max steps set to ${n}.`);
        }
      }
      return;

    case "maxtoolcalls":
      if (!rest) {
        info(`Current max tool calls: ${config.maxToolCalls}`);
      } else {
        const n = parsePositiveInt(rest);
        if (n === null) info("Max tool calls must be a positive integer.");
        else {
          config.maxToolCalls = n;
          saveConfig(config);
          info(`Max tool calls set to ${n}.`);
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
            `compaction trigger:  ${config.compactTriggerPercent}%`,
            `keep tokens:        ${config.compactKeepTokens}`,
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

      info(
        "Usage: /compactcfg [show | trigger <percent> | keep <tokens> | instr <text>]",
      );
      return;
    }

    case "queue":
      if (!rest) {
        if (state.queue.length === 0) {
          info("Queue is empty.");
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
          state.session.name = arg;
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
        applySystemPrompt();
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
          applySystemPrompt();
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
          `max steps:           ${config.maxSteps}`,
          `max tool calls:      ${config.maxToolCalls}`,
          `max repeated calls:  ${config.maxRepeatedCalls}`,
          `context reserve:     ${config.contextReserve}`,
          `max tool chars:      ${config.maxToolOutputChars}`,
          `provider retries:    ${config.maxRetries}`,
          `compact trigger:     ${config.compactTriggerPercent}%`,
          `compact keep:        ${config.compactKeepTokens} tokens`,
          `compact instructions: ${config.compactInstructions}`,
          `reasoning context:   ${config.reasoningInContext ? "include" : "exclude"}`,
          `reasoning display:   ${config.showReasoning ? "show" : "hide"}`,
          `shell mode:          ${config.shellMode}`,
          `workspace:           ${config.allowOutsideWorkspace ? "allow" : "strict"}`,
        ].join("\n"),
      );
      return;

    case "system":
      if (!rest) {
        info(`Current system prompt: ${config.systemPrompt}`);
      } else {
        config.systemPrompt = rest;
        applySystemPrompt();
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
          `tok/s:      ${state.speed === null ? "—" : state.speed.toFixed(1)}`,
          `reasoning ctx: ${config.reasoningInContext ? "include" : "exclude"}`,
          `reasoning display: ${config.showReasoning ? "show" : "hide"}`,
          `shell mode: ${config.shellMode}`,
          `max steps: ${config.maxSteps}`,
          `max tool calls: ${config.maxToolCalls}`,
          `max repeats: ${config.maxRepeatedCalls}`,
          `reserve: ${config.contextReserve}`,
          `tool chars: ${config.maxToolOutputChars}`,
          `retries: ${config.maxRetries}`,
          `compact trigger: ${config.compactTriggerPercent}%`,
          `compact keep: ${config.compactKeepTokens}`,
          `workspace: ${config.allowOutsideWorkspace ? "allow" : "strict"}`,
          `memory: ${config.memoryEnabled ? "on" : "off"} (${countMemories()} entries, ${config.memoryMaxChars} chars)`,
          `config:     ${CONFIG_FILE}`,
        ].join("\n"),
      );
      return;

    case "tools":
      info(TOOL_DEFINITIONS.map((tool) => `  ${tool.function.name} — ${tool.function.description}`).join("\n"));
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

function submitPrompt(text: string): void {
  const refs = parseFileReferences(text);
  const blocks: string[] = [];

  logAction("prompt", { text: redactSecrets(text, config) });
  state.entries.push({ kind: "user", text });

  for (const ref of refs) {
    try {
      const output = readFileForPrompt(ref.path, config, process.cwd());
      blocks.push(`Attached file ${ref.path}:\n${redactSecrets(output, config)}`);
      state.entries.push({
        kind: "tool",
        text: redactSecrets(output, config),
        fileRead: true,
        collapsed: true,
      });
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

  state.messages.push({ role: "user", content });
  drawNow();
  saveCurrentSession();
  void runTurn();
}

function processQueue(): void {
  if (state.queue.length === 0) return;
  const next = state.queue.shift()!;
  state.scrollOffset = 0;
  logAction("queue_processed", {
    message: redactSecrets(next, config),
    pending: state.queue.length,
  });
  debugCall(config, "queue", "process", {
    message: redactSecrets(next, config),
    pending: state.queue.length,
  });
  submitPrompt(next);
}

function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

function askConfirmation(prompt: string): Promise<boolean> {
  return new Promise((resolve) => {
    state.confirm = { prompt, resolve };
    drawNow();
  });
}

async function runTurn(): Promise<void> {
  if (state.streaming) return;

  state.streaming = true;
  escPending = false;
  state.firstTokenAt = null;
  state.outputTokens = 0;
  state.speed = 0;

  logAction("turn_start", {
    messages: state.messages.length,
    tokens: estimateContextTokens(state.messages),
  });
  debugCall(config, "turn", "start", {
    messages: state.messages.length,
    tokens: estimateContextTokens(state.messages),
  });

  const controller = new AbortController();
  state.abort = controller;
  const repeatCounts = new Map<string, number>();
  let steps = 0;
  let toolCallCount = 0;
  let stopReason = "";

  drawNow();

  try {
    while (steps < config.maxSteps) {
      const triggerTokens = compactionTriggerTokens(config);
      if (estimateContextTokens(state.messages) > triggerTokens) {
        const before = estimateContextTokens(state.messages);
        state.messages = await compactMessages(state.messages, config);
        state.tokensUsed = estimateContextTokens(state.messages);
        logAction("compact_triggered", {
          before,
          after: state.tokensUsed,
          triggerTokens,
        });
        debugCall(config, "compaction", "triggered", {
          before,
          after: state.tokensUsed,
          triggerTokens,
        });
        info(
          `Context compaction: ${before.toLocaleString("en-US")} -> ` +
            `${state.tokensUsed.toLocaleString("en-US")} tokens.`,
        );
      }

      const reasoningEntry: Entry = { kind: "reasoning", text: "" };
      if (config.showReasoning) state.entries.push(reasoningEntry);
      const assistantEntry: Entry = { kind: "assistant", text: "" };
      state.entries.push(assistantEntry);

      debugCall(config, "api", "request", {
        provider: config.providerUrl,
        model: config.model,
        messages: state.messages.length,
        tools: TOOL_DEFINITIONS.length,
      });

      const result = await streamChat({
        config,
        messages: state.messages,
        tools: TOOL_DEFINITIONS,
        signal: controller.signal,
        onContent: (chunk) => {
          assistantEntry.text += chunk;
          state.outputTokens += estimateTokens(chunk);
          if (state.firstTokenAt === null) state.firstTokenAt = performance.now();
          const elapsed = Math.max(0.05, (performance.now() - state.firstTokenAt) / 1000);
          state.speed = state.outputTokens / elapsed;
          requestRender();
        },
        onReasoning: (chunk) => {
          reasoningEntry.text += chunk;
          requestRender();
        },
      });

      debugCall(config, "api", "response", {
        contentLength: result.content.length,
        reasoningLength: result.reasoning.length,
        toolCalls: result.toolCalls.length,
        usage: result.usage,
        dsmlTags: result.dsmlTags,
      });

      assistantEntry.text = redactSecrets(result.content, config);
      reasoningEntry.text = redactSecrets(result.reasoning, config);

      if (result.dsmlTags > 0) {
        info(`DSML tag detected in model output; stripped ${result.dsmlTags} tag(s).`);
      }

      const usageTotal = result.usage?.total_tokens;

      if (result.usage?.completion_tokens !== undefined && state.firstTokenAt !== null) {
        const elapsed = Math.max(0.05, (performance.now() - state.firstTokenAt) / 1000);
        state.speed = result.usage.completion_tokens / elapsed;
      }

      const assistantContent = config.reasoningInContext && result.reasoning
        ? `${result.content}\n\n[reasoning]\n${result.reasoning}`
        : result.content;

      if (result.content || result.toolCalls.length || (config.reasoningInContext && result.reasoning)) {
        state.messages.push({
          role: "assistant",
          content: assistantContent,
          tool_calls: result.toolCalls.length ? result.toolCalls : undefined,
        });
      }

      if (usageTotal !== undefined) state.tokensUsed = usageTotal;
      else state.tokensUsed = estimateContextTokens(state.messages);

      if (result.toolCalls.length === 0) break;

      let broke = false;

      for (const call of result.toolCalls) {
        if (toolCallCount >= config.maxToolCalls) {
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

        state.entries.push({ kind: "tool", text: `${call.function.name}(${redactSecrets(args, config)})` });
        logAction("tool_call", {
          name: call.function.name,
          arguments: redactSecrets(args, config),
        });
        debugCall(config, "tool", "call", {
          name: call.function.name,
          arguments: redactSecrets(args, config),
        });
        drawNow();

        let output: string;

        try {
          if (call.function.name === "shell") {
            const parsedArgs = parseToolArguments(args);
            const command = String(parsedArgs.command ?? "");
            if (config.shellMode === "confirm" || isDangerousCommand(command)) {
              const approved = await askConfirmation(`Run shell command? ${command}`);
              if (!approved) {
                output = "Shell command cancelled by user.";
                output = redactSecrets(output, config);
                logAction("tool_cancelled", { name: call.function.name });
                debugCall(config, "tool", "cancelled", { name: call.function.name });
                state.entries.push({ kind: "tool", text: output });
                state.messages.push({
                  role: "tool",
                  tool_call_id: call.id,
                  name: call.function.name,
                  content: output,
                });
                drawNow();
                continue;
              }
            }
          }

          output = await runTool(call.function.name, args, config, process.cwd());
        } catch (error) {
          output = `Tool error: ${(error as Error).message}`;
        }

        output = redactSecrets(output, config);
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
        // A memory written mid-turn must reach the system prompt before the next step.
        if (call.function.name === "remember" && !output.startsWith("Tool error")) {
          applySystemPrompt();
          logAction("memory_change", { change: "tool_remember" });
          debugCall(config, "memory", "tool_remember", {});
        }
        const fileRead = call.function.name === "read_file";
        state.entries.push({
          kind: "tool",
          text: output,
          fileRead,
          collapsed: fileRead ? true : undefined,
        });
        state.messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.function.name,
          content: output,
        });
        drawNow();
      }

      if (broke) break;
      steps += 1;
    }

    if (stopReason) info(stopReason);
    else if (steps >= config.maxSteps) info(`Stopped after ${config.maxSteps} steps.`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logAction("turn_error", { message });
    debugCall(config, "turn", "error", { message });
    if (message.toLowerCase().includes("abort")) {
      info("Generation interrupted.");
    } else {
      state.entries.push({ kind: "error", text: message });
    }
  } finally {
    state.streaming = false;
    escPending = false;
    state.abort = null;
    state.confirm = null;
    drawNow();
    saveCurrentSession();
    logAction("session_saved", {
      id: state.session.id,
      name: state.session.name,
      tokens: state.tokensUsed,
      messages: state.messages.length,
    });
    processQueue();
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

    stdin.resume();
    stdin.on("data", (buffer: Buffer) => {
      const text = Buffer.isBuffer(buffer) ? buffer.toString("utf8") : String(buffer);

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

function start(): void {
  logAction("session_start", {
    id: state.session.id,
    name: state.session.name,
  });

  if (useAltScreen) process.stdout.write("\x1b[?1049h\x1b[?25h");
  process.stdout.write("\x1b[?1000h\x1b[?1006h");
  attachInput();
  drawNow();

  process.stdout.on("resize", requestRender);
  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    if (state.streaming) state.abort?.abort();
    else quit(0);
  });
}

start();
