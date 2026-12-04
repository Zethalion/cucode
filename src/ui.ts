import { stripDSML } from "./dsml";
import { redactSecrets } from "./redact";
import type { Config } from "./config";

export type EntryKind = "user" | "assistant" | "reasoning" | "tool" | "error" | "info";

export interface Entry {
  kind: EntryKind;
  text: string;
}

export type MenuFieldKey =
  | "providerUrl"
  | "apiKey"
  | "model"
  | "maxContext"
  | "reasoningInContext"
  | "shellMode"
  | "compactTriggerPercent"
  | "compactKeepTokens"
  | "compactInstructions";

export interface MenuField {
  key: MenuFieldKey;
  label: string;
  value: string;
}

export interface MenuState {
  open: boolean;
  fields: MenuField[];
  index: number;
  notice: string;
}

export interface FilePopupState {
  query: string;
  start: number;
  matches: string[];
  index: number;
}

export interface ScreenState {
  cols: number;
  rows: number;
  config: Config;
  entries: Entry[];
  input: string;
  cursor: number;
  menu: MenuState | null;
  speed: number | null;
  usedTokens: number;
  streaming: boolean;
  scrollOffset: number;
  queueCount: number;
  confirm: string | null;
  filePopup: FilePopupState | null;
}

const RESET = "\x1b[0m";

const ENTRY_COLOR: Record<EntryKind, string> = {
  user: "\x1b[96m",
  assistant: "\x1b[97m",
  reasoning: "\x1b[90m",
  tool: "\x1b[33m",
  error: "\x1b[31m",
  info: "\x1b[36m",
};

const ENTRY_LABEL: Record<EntryKind, string> = {
  user: "you › ",
  assistant: "ds › ",
  reasoning: "think › ",
  tool: "tool › ",
  error: "err › ",
  info: "info › ",
};

export function truncatePlain(text: string, width: number): string {
  if (width <= 0) return "";
  if (text.length <= width) return text;
  return text.slice(0, Math.max(0, width - 1)) + "…";
}

function wrapText(text: string, width: number): string[] {
  const w = Math.max(1, width);
  const result: string[] = [];
  for (const raw of text.split("\n")) {
    if (raw.length <= w) {
      result.push(raw);
    } else {
      for (let i = 0; i < raw.length; i += w) {
        result.push(raw.slice(i, i + w));
      }
    }
  }
  return result;
}

function renderEntry(entry: Entry, width: number, config: Config): string[] {
  const cleaned = redactSecrets(stripDSML(entry.text).text, config);
  if (!cleaned.trim()) return [];
  const label = ENTRY_LABEL[entry.kind] ?? "";
  const color = ENTRY_COLOR[entry.kind] ?? "";
  const contentWidth = Math.max(8, width - label.length);
  const wrapped = wrapText(cleaned, contentWidth);
  return wrapped.map((line, index) => {
    const prefix = index === 0 ? label : " ".repeat(label.length);
    return `${color}${prefix}${line}${RESET}`;
  });
}

export function renderTranscript(entries: Entry[], width: number, config: Config): string[] {
  const lines: string[] = [];
  for (const entry of entries) {
    if (entry.kind === "reasoning" && !config.showReasoning) continue;
    const rendered = renderEntry(entry, width, config);
    if (rendered.length) {
      lines.push(...rendered);
      lines.push("");
    }
  }
  return lines;
}

function renderHeader(config: Config, cols: number): string {
  const header = `cucode  ·  ${config.model}  ·  ESC config  ·  /help`;
  return `\x1b[1;36m${truncatePlain(header, cols)}${RESET}`;
}

function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

function renderStatus(state: ScreenState, cols: number): string {
  const speed = state.speed === null ? "— tok/s" : `${state.speed.toFixed(1)} tok/s`;
  const ctx = `ctx ${formatNumber(state.usedTokens)}/${formatNumber(state.config.maxContext)}`;
  const shell = state.config.shell === "bash" ? "bash (git)" : "pwsh";
  const mode = state.streaming ? "streaming" : "idle";
  const scroll = state.scrollOffset > 0 ? `  ·  ↑${state.scrollOffset}` : "";
  const queue = state.queueCount > 0 ? `  ·  queue ${state.queueCount}` : "";
  const text = `${speed}  ·  ${ctx}  ·  ${shell}  ·  ${mode}${scroll}${queue}`;
  return `\x1b[90m${truncatePlain(text, cols)}${RESET}`;
}

function renderMenu(menu: MenuState, cols: number): { lines: string[]; cursorCol: number } {
  const lines: string[] = [];
  let selectedValueLength = 0;

  for (let i = 0; i < menu.fields.length; i += 1) {
    const field = menu.fields[i];
    const selected = i === menu.index;
    let value = field.value;
    if (!selected && field.key === "apiKey" && value) value = "********";
    if (selected) selectedValueLength = value.length;

    const label = field.label.padEnd(16);
    const prefix = selected ? "▸ " : "  ";
    const caret = selected ? "▏" : "";
    const line = `${prefix}${label} ${value}${caret}`;
    lines.push(`${selected ? "\x1b[35;1m" : "\x1b[90m"}${truncatePlain(line, cols)}${RESET}`);
  }

  if (menu.notice) {
    lines.push(`\x1b[31m${truncatePlain(menu.notice, cols)}${RESET}`);
  }

  // value starts at column 20 (1-indexed); cursor sits after the value, at the caret
  return { lines, cursorCol: Math.min(cols, 20 + selectedValueLength) };
}

export function renderFilePopup(
  popup: FilePopupState,
  cols: number,
  rows: number,
): string[] {
  const width = Math.max(20, cols);
  const maxItems = Math.max(1, Math.min(popup.matches.length, rows - 8));
  const start = Math.max(
    0,
    Math.min(popup.index - Math.floor(maxItems / 2), popup.matches.length - maxItems),
  );
  const shown = popup.matches.slice(start, start + maxItems);
  const windowIndex = popup.index - start;

  const label = popup.query ? `@ files: ${popup.query}` : "@ files";
  const topText = ` ${truncatePlain(label, width - 6)} `;
  const topFill = Math.max(0, width - 3 - topText.length);
  const lines: string[] = [
    `\x1b[36m┌─${topText}${"─".repeat(topFill)}┐${RESET}`,
  ];

  if (shown.length === 0) {
    const text = "  (no matching files)";
    const pad = Math.max(0, width - 2 - text.length);
    lines.push(`\x1b[90m│${text}${" ".repeat(pad)}│${RESET}`);
  } else {
    for (let i = 0; i < shown.length; i += 1) {
      const selected = i === windowIndex;
      const marker = selected ? "▸ " : "  ";
      const text = marker + shown[i];
      const pad = Math.max(0, width - 2 - text.length);
      lines.push(
        `${selected ? "\x1b[35;1m" : "\x1b[33m"}│${text}${" ".repeat(pad)}│${RESET}`,
      );
    }
  }

  lines.push(`\x1b[36m└${"─".repeat(width - 2)}┘${RESET}`);
  lines.push(
    `\x1b[90m${truncatePlain("↑↓ choose · Enter insert · Esc close", width)}${RESET}`,
  );

  return lines;
}

export function filePopupHeight(
  popup: FilePopupState | null,
  cols: number,
  rows: number,
): number {
  if (!popup) return 0;
  return renderFilePopup(popup, cols, rows).length;
}

export function renderScreen(state: ScreenState): {
  lines: string[];
  cursorRow: number;
  cursorCol: number;
} {
  const cols = Math.max(20, state.cols);
  const rows = Math.max(8, state.rows);
  const lines: string[] = [renderHeader(state.config, cols)];

  if (state.menu?.open) {
    const menu = renderMenu(state.menu, cols);
    for (const line of menu.lines) {
      if (lines.length < rows - 2) lines.push(line);
    }
    while (lines.length < rows - 2) lines.push("");
    lines.push(`\x1b[90m${truncatePlain("Tab / ↑↓ select · Enter save · Esc close", cols)}${RESET}`);
    lines.push(renderStatus(state, cols));

    const cursorRow = Math.min(rows - 1, 2 + state.menu.index);
    return { lines, cursorRow, cursorCol: menu.cursorCol };
  }

  const popupLines = state.filePopup
    ? renderFilePopup(state.filePopup, cols, rows)
    : [];
  const transcript = renderTranscript(state.entries, cols, state.config);
  const area = Math.max(0, rows - 3 - popupLines.length);
  const maxOffset = Math.max(0, transcript.length - area);
  const offset = Math.min(Math.max(0, state.scrollOffset), maxOffset);
  const start = Math.max(0, transcript.length - area - offset);
  for (let i = start; i < transcript.length; i += 1) lines.push(transcript[i]);
  for (const line of popupLines) {
    if (lines.length < rows - 2) lines.push(line);
  }
  while (lines.length < rows - 2) lines.push("");

  let inputLine: string;
  let cursorCol: number;

  if (state.confirm) {
    const raw = `? ${state.confirm} [y/N] `;
    inputLine = truncatePlain(raw, cols);
    cursorCol = Math.min(cols, inputLine.length + 1);
  } else {
    const prompt = "❯ ";
    const available = Math.max(1, cols - prompt.length);
    const cursor = Math.min(Math.max(0, state.cursor), state.input.length);

    let start = 0;
    if (state.input.length > available) {
      const half = Math.floor(available / 2);
      start = Math.max(0, Math.min(state.input.length - available, cursor - half));
    }

    const shown = state.input.slice(start, start + available);
    inputLine = truncatePlain(prompt + shown, cols);
    cursorCol = Math.min(cols, prompt.length + (cursor - start) + 1);
  }

  lines.push(inputLine);
  lines.push(renderStatus(state, cols));

  return {
    lines,
    cursorRow: rows - 1,
    cursorCol,
  };
}
