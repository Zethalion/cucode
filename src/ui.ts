import { stripDSML } from "./dsml";
import { redactSecrets } from "./redact";
import type { Config } from "./config";

export type EntryKind = "user" | "assistant" | "reasoning" | "tool" | "error" | "info";

export interface Entry {
  kind: EntryKind;
  text: string;
  fileRead?: boolean;
  collapsed?: boolean;
}

export interface ClickRegion {
  start: number;
  end: number;
  entryIndex: number;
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

const FILE_BOX_BORDER = "\x1b[90m";
const FILE_BOX_COLOR = "\x1b[33m";
const FILE_BOX_MAX_LINES = 8;

function fileBoxTopBorder(label: string, width: number): string {
  const text = ` ${truncatePlain(label, width - 6)} `;
  const fill = Math.max(0, width - 3 - text.length);
  return `${FILE_BOX_BORDER}┌─${text}${"─".repeat(fill)}┐${RESET}`;
}

function fileBoxBottomBorder(label: string, width: number): string {
  const text = ` ${truncatePlain(label, width - 6)} `;
  const fill = Math.max(0, width - 3 - text.length);
  return `${FILE_BOX_BORDER}└─${text}${"─".repeat(fill)}┘${RESET}`;
}

function fileBoxContentLine(text: string, width: number): string {
  const innerWidth = width - 2;
  const clipped = truncatePlain(text, innerWidth);
  const padding = Math.max(0, innerWidth - clipped.length);
  return `${FILE_BOX_BORDER}│${FILE_BOX_COLOR}${clipped}${" ".repeat(padding)}${RESET}${FILE_BOX_BORDER}│${RESET}`;
}

function renderFileReadEntry(entry: Entry, width: number, config: Config): string[] {
  const cleaned = redactSecrets(stripDSML(entry.text).text, config);
  const rawLines = cleaned.split(/\r?\n/);
  const collapsed = entry.collapsed ?? true;
  const boxWidth = Math.max(20, width);
  const lines: string[] = [];

  if (collapsed) {
    const shown = rawLines.slice(0, FILE_BOX_MAX_LINES);
    const hidden = Math.max(0, rawLines.length - shown.length);
    lines.push(fileBoxTopBorder(`read_file · ${rawLines.length} lines`, boxWidth));
    for (const line of shown) {
      lines.push(fileBoxContentLine(line, boxWidth));
    }
    const hint = hidden > 0 ? `LMB expand · ${hidden} more` : "LMB expand";
    lines.push(fileBoxBottomBorder(hint, boxWidth));
    return lines;
  }

  lines.push(fileBoxTopBorder(`read_file · ${rawLines.length} lines · expanded`, boxWidth));
  const innerWidth = boxWidth - 2;
  for (const raw of rawLines) {
    const wrapped = wrapText(raw, innerWidth);
    for (const chunk of wrapped) {
      lines.push(fileBoxContentLine(chunk, boxWidth));
    }
  }
  lines.push(fileBoxBottomBorder("LMB collapse", boxWidth));
  return lines;
}

function renderEntry(entry: Entry, width: number, config: Config): string[] {
  if (entry.fileRead) return renderFileReadEntry(entry, width, config);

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

export function renderTranscriptDetailed(
  entries: Entry[],
  width: number,
  config: Config,
): { lines: string[]; regions: ClickRegion[] } {
  const lines: string[] = [];
  const regions: ClickRegion[] = [];

  for (let entryIndex = 0; entryIndex < entries.length; entryIndex += 1) {
    const entry = entries[entryIndex];
    if (entry.kind === "reasoning" && !config.showReasoning) continue;

    const rendered = renderEntry(entry, width, config);
    if (!rendered.length) continue;

    const start = lines.length;
    lines.push(...rendered);
    lines.push("");

    if (entry.fileRead) {
      regions.push({
        start,
        end: start + rendered.length - 1,
        entryIndex,
      });
    }
  }

  return { lines, regions };
}

export function renderTranscript(entries: Entry[], width: number, config: Config): string[] {
  return renderTranscriptDetailed(entries, width, config).lines;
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

const INPUT_BG = "\x1b[100m";
const INPUT_BORDER = "\x1b[36m";
const INPUT_MAX_CONTENT_ROWS = 5;

export function renderInputBox(
  input: string,
  cursor: number,
  cols: number,
  rows: number,
  prompt = "❯ ",
): { lines: string[]; cursorRow: number; cursorCol: number } {
  const width = Math.max(20, cols);
  const innerWidth = width - 2;
  const prefixWidth = prompt.length;
  const textWidth = Math.max(1, innerWidth - prefixWidth);
  const normalizedCursor = Math.min(Math.max(0, cursor), input.length);

  const chunks: string[] = [];
  for (let i = 0; i < input.length; i += textWidth) {
    chunks.push(input.slice(i, i + textWidth));
  }
  if (chunks.length === 0) chunks.push("");

  let cursorLine = Math.floor(normalizedCursor / textWidth);
  let cursorOffset = normalizedCursor % textWidth;

  // Put the caret on a new empty line when it sits exactly at a wrap boundary.
  if (
    normalizedCursor > 0 &&
    normalizedCursor === input.length &&
    normalizedCursor % textWidth === 0
  ) {
    cursorLine = normalizedCursor / textWidth;
    cursorOffset = 0;
    if (chunks.length <= cursorLine) chunks.push("");
  }

  if (cursorLine >= chunks.length) {
    cursorLine = chunks.length - 1;
    cursorOffset = Math.min(chunks[cursorLine].length, textWidth);
  }

  const maxContentRows = Math.max(
    1,
    Math.min(INPUT_MAX_CONTENT_ROWS, rows - 5),
  );
  const totalLines = chunks.length;
  const visibleRows = Math.min(maxContentRows, totalLines);
  const startLine = Math.max(
    0,
    Math.min(cursorLine - visibleRows + 1, totalLines - visibleRows),
  );
  const relativeCursorRow = cursorLine - startLine;
  const relativeCursorCol = 2 + prefixWidth + cursorOffset;

  const lines: string[] = [
    `${INPUT_BORDER}┌${"─".repeat(width - 2)}┐${RESET}`,
  ];

  for (let lineIndex = startLine; lineIndex < startLine + visibleRows; lineIndex += 1) {
    const chunk = chunks[lineIndex] ?? "";
    const prefix = lineIndex === 0 ? prompt : " ".repeat(prefixWidth);
    const text = prefix + chunk;
    const padding = Math.max(0, innerWidth - text.length);
    lines.push(
      `${INPUT_BORDER}│${INPUT_BG}${text}${" ".repeat(padding)}${RESET}${INPUT_BORDER}│${RESET}`,
    );
  }

  lines.push(`${INPUT_BORDER}└${"─".repeat(width - 2)}┘${RESET}`);

  return {
    lines,
    cursorRow: 1 + relativeCursorRow,
    cursorCol: relativeCursorCol,
  };
}

export function renderScreen(state: ScreenState): {
  lines: string[];
  cursorRow: number;
  cursorCol: number;
  clickRegions: ClickRegion[];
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
    return { lines, cursorRow, cursorCol: menu.cursorCol, clickRegions: [] };
  }

  const popupLines = state.filePopup
    ? renderFilePopup(state.filePopup, cols, rows)
    : [];
  const inputBox = state.confirm
    ? renderInputBox(
        `? ${state.confirm} [y/N] `,
        `? ${state.confirm} [y/N] `.length,
        cols,
        rows,
        "",
      )
    : renderInputBox(state.input, state.cursor, cols, rows);

  const transcriptDetails = renderTranscriptDetailed(state.entries, cols, state.config);
  const transcript = transcriptDetails.lines;
  const area = Math.max(0, rows - 2 - popupLines.length - inputBox.lines.length);
  const maxOffset = Math.max(0, transcript.length - area);
  const offset = Math.min(Math.max(0, state.scrollOffset), maxOffset);
  const start = Math.max(0, transcript.length - area - offset);
  for (let i = start; i < transcript.length; i += 1) lines.push(transcript[i]);

  const clickRegions: ClickRegion[] = [];
  for (const region of transcriptDetails.regions) {
    const regionStart = Math.max(region.start, start);
    const regionEnd = Math.min(region.end, transcript.length - 1);
    if (regionStart <= regionEnd) {
      clickRegions.push({
        start: 2 + (regionStart - start),
        end: 2 + (regionEnd - start),
        entryIndex: region.entryIndex,
      });
    }
  }

  const beforeInput = rows - 1 - inputBox.lines.length;
  for (const line of popupLines) {
    if (lines.length < beforeInput) lines.push(line);
  }
  while (lines.length < beforeInput) lines.push("");

  const inputStart = lines.length;
  for (const line of inputBox.lines) lines.push(line);
  lines.push(renderStatus(state, cols));

  return {
    lines,
    cursorRow: inputStart + inputBox.cursorRow + 1,
    cursorCol: inputBox.cursorCol,
    clickRegions,
  };
}
