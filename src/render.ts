import { handleKey } from "./dispatch";
import { headerTabs, sessionTabScroll, sessionViewTabs, state, tabScroll, tabs } from "./sessions";
import { runTurn, runningShellJobCount, shellJobs, workerJobs } from "./turn";
import { selection, shellPick, speedMode, thinkPick } from "./input";
import type { SubagentLogEntry } from "./subagents";
import { buildStatsRows } from "./stats";
// (phase 7) moved to input.ts:
// The TUI screen layer: transcript windowing and its render cache, the
// status-row notice, the graphics capability probe, and the frame
// painters. Carved from main.ts in the main-split refactor, verbatim;
// setEscHintShown and popKittyKeyboard are the two seams for writes that
// belong to code still in main.ts.

import { actionCall } from "./debug";
import { CELL_SIZE_QUERY, DA1_QUERY, ImageMode, KITTY_DELETE_VIEWPORT, KITTY_QUERY, ProbeResult, collectSixelMarkers, createProbeResult, decideMode, expandKittyMarkers, imageMode, kittyRecord, kittyTransmitFrames, placementFor, previewScale, setCellPixels, setImageMode, sixelData, sixelRecord } from "./plugins/graphics";
import { IMAGE_THUMB_H, IMAGE_THUMB_W, PixelData, decodeKey, imageKnown, loadImage, peekImage } from "./plugins/image";
import { decodeKeys } from "./keys";
import { appendSessionEntry, readSessionEntries } from "./session";
import { stripControls } from "./text";
import { ClickRegion, Entry, ScrollbarInfo, TranscriptRender, TranscriptView, applySelection, filePopupHeight, renderInputBox, renderScreen, renderSysView, renderTranscriptDetailed, rowUpdate, shellJobLabel, slashPopupHeight, subagentLabel, suggestionPopupHeight, transcriptView } from "./ui";
import type { AppState } from "./main";
import { pluginSessionViewLines } from "./surfaces";
import { cleanup, config, cursorBlinkOn, info, quit, rawMode, useAltScreen } from "./main";
import { join, resolve } from "node:path";

/** The last drawn screen rows (pre-highlight), for text extraction. */
export let screenLines: string[] = [];
// Transient status-row notice (copy confirmations and similar ephemera). It
// lives on the bottom status line instead of the chat transcript and expires
// on its own, so it never shifts the conversation.
export let statusNote: string | null = null;
export let statusNoteTimer: ReturnType<typeof setTimeout> | null = null;

// True while the armed-ESC hint is the standing (untimed) notice: any other
// note replaces it, and disarming the interrupt clears it.
export let escHintShown = false;
export function setStatusNote(text: string, ms = 4000): void {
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

export function clearStatusNote(): void {
  statusNote = null;
  if (statusNoteTimer) {
    clearTimeout(statusNoteTimer);
    statusNoteTimer = null;
  }
  drawNow();
}
// Last cursor style written to the terminal, so drawNow only re-emits the
// DECSCUSR/OSC sequences when the mode actually flips.
export let lastCursorStyle = "";
/** Re-emit the terminal cursor shape after a screen switch resets it. */
export function resetCursorStyle(): void { lastCursorStyle = ""; }
export let renderTimer: ReturnType<typeof setTimeout> | null = null;
export let lastLines: string[] = [];
export let lastRows = 0;
export let lastCols = 0;
export let lastSixelJobs: { row: number; id: number }[] = [];
// True while the previous frame left kitty placements on screen: the frame
// after the last image scrolls away still needs the full clear+repaint so
// KITTY_DELETE_VIEWPORT retires the stranded picture.
let lastKittyLive = false;
// Eviction only has work when entries moved; remember the last revision we
// ran it for so idle frames skip the pass entirely.
let lastEvictEntriesRev = -1;
export let lastTranscriptLength = 0;
export let clickRegions: ClickRegion[] = [];
export let scrollbarInfo: ScrollbarInfo | null = null;

export function cols(): number {
  return Math.max(20, Number(process.stdout.columns) || Number(process.env.COLUMNS) || 100);
}

export function rows(): number {
  return Math.max(8, Number(process.stdout.rows) || Number(process.env.LINES) || 30);
}

/**
 * Transcript render cache. Scrolling only changes the viewport slice, so the
 * rendered lines are memoized per (entries revision, width, config) and
 * re-slicing them is O(viewport). Without this every scroll keystroke
 * re-rendered the entire history — several times per keypress, which is what
 * made long sessions crawl.
 */
export interface TranscriptCache {
  key: string;
  full: TranscriptRender;
  narrow: TranscriptRender | null;
}

export let transcriptCache: TranscriptCache | null = null;

/** In-memory transcript window: older lines are evicted and paged from the log. */
export const TRANSCRIPT_WINDOW_LINES = 500;
export const PAGING_BATCH_LINES = 500;

export function bumpTranscript(st: AppState = state): void {
  st.entriesRev += 1;
}

/** Push a finalized entry: stamp, memory + append-only log + cache invalidation. */
export function addEntry(entry: Entry, st: AppState = state): void {
  if (entry.t === undefined) entry.t = Date.now();
  st.entries.push(entry);
  appendSessionEntry(st.session.id, entry);
  bumpTranscript(st);
}

/**
 * The subtask output pane: while a shell or worker tab is open on this tab,
 * the transcript area shows that subtask — what it is, how long it has run and
 * what it has printed — instead of the conversation. These entries are
 * synthetic (never logged to the session), and the revision string changes
 * whenever the pane's content does, so the render cache refreshes with it.
 */
export function jobViewEntries(st: AppState): { entries: Entry[]; revision: string } | null {
  const id = st.jobView;
  if (id === null) return null;
  if (st.jobViewKind === "worker") return workerViewEntries(st, id);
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

/**
 * The subagent worker's own session, as the pane shows it: the brief it was
 * handed, what it said each round, and a capped excerpt of every tool result it
 * read. The wire log can run to hundreds of thousands of tokens; the pane shows
 * the same work at a readable size, so watching a worker costs no scrollback.
 */
function workerViewEntries(st: AppState, id: number): { entries: Entry[]; revision: string } | null {
  const owned = workerJobs.get(id);
  if (!owned || owned.owner !== st) return null;
  const worker = owned.worker;
  const elapsedS = worker.startedAt
    ? Math.max(0, Math.round(((worker.endedAt || Date.now()) - worker.startedAt) / 1000))
    : 0;
  const phase = worker.killed
    ? "stopped"
    : worker.done
      ? `done in ${elapsedS}s`
      : worker.startedAt === 0
        ? "queued (waiting for a free worker slot)"
        : `running ${elapsedS}s`;
  const entries: Entry[] = [
    {
      kind: "info",
      text:
        `subagent ${worker.id} · ${subagentLabel(worker.task)} · ${phase}\n` +
        `${worker.steps} round(s) · ${worker.toolCalls} tool call(s)` +
        (worker.scope ? ` · scope: ${worker.scope}` : ""),
    },
    ...worker.log.map((e: SubagentLogEntry) => ({ kind: e.kind, text: e.text, t: e.t } as Entry)),
    {
      kind: "info",
      text: worker.done
        ? "Finished. Press Esc or click a session tab to go back to the conversation."
        : "Still reading. Press Esc or click a session tab to go back to the conversation.",
    },
  ];
  const last = worker.log.at(-1);
  return {
    entries,
    revision: `${phase}|${worker.log.length}|${last ? last.text.length : 0}|${worker.toolCalls}`,
  };
}

export function getTranscriptRender(c: number, area: number): TranscriptRender {
  const sysView = state.sessionView === "sys";
  const pluginLines = !sysView && state.sessionView !== "chat"
    ? pluginSessionViewLines(state.sessionView, { state, config, cwd: process.cwd(), width: c })
    : undefined;
  const pluginView = pluginLines !== undefined;
  const view = sysView || pluginView ? null : jobViewEntries(state);
  const sysMessages = sysView
    ? state.messages.filter((message) => message.role === "system")
    : [];
  // Older session records predate message timestamps. Their session start is
  // a stable, meaningful fallback for the Sys headings.
  const sysFallbackTimestamp = sysView ? Date.parse(state.session.createdAt) : NaN;
  // Every config value renderTranscript reads must be in the key, or a saved
  // change is invisible: the transcript is served from the cache until some
  // other knob moves. Diff layout is the classic case - saving it adds no
  // entry (the confirmation is a status line), so entriesRev holds still and
  // the chat keeps drawing the old layout, looking unsaved.
  const knobs =
    `${config.showReasoning ? 1 : 0}${config.chatShowReasoning ? 1 : 0}${config.showMemoryOps ? 1 : 0}${config.ambiguousWide ? 1 : 0}${config.extendedSessionView ? 1 : 0}|${config.userNick}|${config.diffMode}|${state.cucodeMode}|${state.persona ?? ""}`;
  // Who is speaking, and whether thinking is on, belong to the surface rather
  // than to the entries: the same entry log renders as "cucode" in code mode and
  // as the persona's name in chat.
  const tview: TranscriptView = transcriptView(
    state.cucodeMode,
    state.persona,
    config.showReasoning,
    config.chatShowReasoning,
  );
  const key = pluginView
    ? `${state.uid}|plugin:${state.sessionView}|${c}|${pluginLines.join("\n")}`
    : sysView
      ? `${state.uid}|sys|${c}|${config.debugRawSys ? 1 : 0}|${Number.isFinite(sysFallbackTimestamp) ? sysFallbackTimestamp : ""}|${JSON.stringify(sysMessages)}`
      : view
        ? `${state.uid}|job|${state.jobViewKind}|${state.jobView}|${view.revision}|${c}|${knobs}`
        : `${state.uid}|${state.entriesRev}|${c}|${knobs}`;
  if (!transcriptCache || transcriptCache.key !== key) {
    const full = pluginView
      ? { lines: pluginLines, regions: [], ranges: [], width: c, showBar: false }
      : sysView
        ? renderSysView(sysMessages, config.debugRawSys, c, sysFallbackTimestamp)
        : {
            ...renderTranscriptDetailed(view ? view.entries : state.entries, c, config, tview),
            width: c,
            showBar: false,
          };
    transcriptCache = { key, full, narrow: null };
  }
  const cache = transcriptCache;
  if (area <= 0 || cache.full.lines.length <= area) return cache.full;
  if (!cache.narrow) {
    const narrowPluginLines = pluginView
      ? pluginSessionViewLines(state.sessionView, { state, config, cwd: process.cwd(), width: Math.max(1, c - 2) })
      : undefined;
    const narrower = pluginView
      ? { lines: narrowPluginLines ?? pluginLines, regions: [], ranges: [], width: Math.max(1, c - 2), showBar: true }
      : sysView
        ? {
            ...renderSysView(
              sysMessages,
              config.debugRawSys,
              Math.max(1, c - 2),
              sysFallbackTimestamp,
            ),
            width: Math.max(1, c - 2),
            showBar: true,
          }
        : {
            ...renderTranscriptDetailed(
              view ? view.entries : state.entries,
              Math.max(1, c - 2),
              config,
              tview,
            ),
            width: Math.max(1, c - 2),
            showBar: true,
          };
    cache.narrow = narrower;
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

export function maybeEvict(): void {
  if (state.scrollOffset !== 0) return; // reading history: don't pull the rug
  // While a synthetic pane or a full-size view is on screen the render
  // cache holds content that is not the conversation: its ranges say nothing
  // about which session entries scrolled away.
  if (state.jobView !== null || state.sessionView !== "chat") return;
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
 * `linesNeeded` sizes the read to what the scroll asks for: the in-memory
 * window is a sliding buffer, it grows only as far as the view moves, so
 * newly paged rows land exactly where the user is scrolling instead of
 * shoving the visible content around in a 500-line batch. The default keeps
 * the whole-batch behavior for callers that want it. Returns the number of
 * lines added above the current window.
 */
export function loadOlderEntries(linesNeeded: number = PAGING_BATCH_LINES): number {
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
  while (from > 0 && addedLines < linesNeeded) {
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
export function scrollUp(delta: number): void {
  const max = maxScrollOffset();
  // Synthetic panes and full-size views hold their own content: no session
  // history to page while they are on screen.
  if (state.jobView !== null || state.sessionView !== "chat") {
    state.scrollOffset = Math.min(max, state.scrollOffset + delta);
    drawNow();
    return;
  }
  if (state.scrollOffset + delta > max && state.pagedBase > 0) {
    // Sliding window: read exactly the lines the scroll needs beyond the
    // current top, so the buffer's edge slides by the same amount the view
    // moves and the visible rows never jump. A ctrl-home press (delta
    // MAX_SAFE_INTEGER) slides straight to the oldest entry.
    const added = loadOlderEntries(state.scrollOffset + delta - max);
    if (added > 0) {
      state.scrollOffset = Math.min(maxScrollOffset(), max + delta);
      drawNow();
      return;
    }
  }
  state.scrollOffset = Math.min(max, state.scrollOffset + delta);
  drawNow();
}

export function transcriptForScreen(
  c: number,
  r: number,
): { lines: string[]; area: number; render: TranscriptRender } {
  const popupHeight = state.slashPopup
    ? slashPopupHeight(state.slashPopup, c, r)
    : state.filePopup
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
  // One row is the original header; extended mode adds the session bar below
  // it. Keep the cached transcript's viewport aligned with renderScreen.
  const headerRows = config.extendedSessionView ? 2 : 1;
  const area = Math.max(0, r - 1 - headerRows - popupHeight - inputBox.lines.length);
  const render = getTranscriptRender(c, area);
  return { lines: render.lines, area, render };
}

/**
 * Scroll the conversation so an absolute session-entry index is centered in
 * the transcript. Older entries are paged back from the append-only log when
 * necessary; the conversation itself is never cut or rewritten.
 */
export function jumpToEntry(entryIndex: number): boolean {
  if (!Number.isInteger(entryIndex) || entryIndex < 0) return false;

  // A jump always returns to the ordinary conversation, not a shell pane or
  // a full-size view.
  state.jobView = null;
  state.jobViewKind = "shell";
  state.sessionView = "chat";
  state.statsPopup = false;

  // `entryIndex` is absolute in the session log, while `state.entries` is a
  // sliding window. Load the older prefix when the target is before it.
  if (state.pagedBase > 0 && entryIndex < state.pagedBase) {
    loadOlderEntries(Number.MAX_SAFE_INTEGER);
  }
  let localIndex = entryIndex - state.pagedBase;

  // A restored or externally edited session can have a log that is ahead of
  // its in-memory window even with pagedBase zero. In that case, use the log
  // as the source rather than silently doing nothing.
  if (localIndex < 0 || localIndex >= state.entries.length) {
    const log = readSessionEntries(state.session.id);
    if (log.length === 0 || entryIndex >= log.length) return false;
    state.entries = log.slice();
    state.pagedBase = 0;
    bumpTranscript();
    localIndex = entryIndex;
  }

  const { area, render } = transcriptForScreen(cols(), rows());
  const range = render.ranges.find((candidate) => candidate.entryIndex === localIndex);
  if (!range) return false;

  // drawNow() compensates for transcript growth using this value. The render
  // just measured is the exact frame that will be painted next.
  lastTranscriptLength = render.lines.length;
  const maxOffset = Math.max(0, render.lines.length - area);
  const desiredStart = Math.max(0, range.start - Math.floor(area / 2));
  state.scrollOffset = Math.max(
    0,
    Math.min(maxOffset, render.lines.length - area - desiredStart),
  );
  drawNow();
  return true;
}

export function maxScrollOffset(): number {
  const { lines, area } = transcriptForScreen(cols(), rows());
  return Math.max(0, lines.length - area);
}

// --- graphics protocol probe -----------------------------------------------------
// Startup asks the terminal three questions at once: do you speak kitty
// (ESC[?u), do you speak sixel (DA1 answers ";4"), and how big is a cell in
// pixels (16t). Reply bytes are swallowed; anything else the user typed ends
// the probe and replays as keys, so early input is never delayed.
export let graphicsProbe: { res: ProbeResult; buf: string; timer: ReturnType<typeof setTimeout> } | null = null;
export let graphicsForced: ImageMode | null = null;
// True while the kitty keyboard protocol's disambiguate flag is pushed:
// modified keys (Shift+Enter!) then arrive as distinct CSI-u sequences
// instead of bare characters. Set by finishGraphicsProbe only on terminals
// that answered the ?u query; popped again in cleanup.
export let kittyKeysOn = false;

export function applyGraphicsMode(next: ImageMode): void {
  if (next !== imageMode()) {
    setImageMode(next);
    bumpTranscript(); // cached half-block thumbnail lines are now wrong
  }
}

export function startGraphicsProbe(): void {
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

export function finishGraphicsProbe(): void {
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
export function thumbBudget(): { w: number; h: number } {
  const s = previewScale();
  // IMAGE_THUMB_H is a pixel budget (2px per cell row in blocks mode), so
  // height scales from cell rows: IMAGE_THUMB_H / 2.
  return { w: IMAGE_THUMB_W * s.w, h: (IMAGE_THUMB_H / 2) * s.h };
}

export function popupBudget(): { pw: number; ph: number } {
  const s = previewScale();
  return {
    pw: Math.max(40, (cols() - 10) * s.w),
    ph: Math.max(40, (rows() - 10) * s.h),
  };
}


/** Send decoded pixels to the terminal once and remember where to place them. */
export function graphicsTransmit(key: string, data: PixelData | null): void {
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

export function drawNow(): void {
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
  // The thumb budget is screen-derived, so it is computed once per frame, and
  // the loop records whether any placement is live: the graphics branches
  // below only pay their clear/scan cost when an image is actually on screen.
  const thumb = thumbBudget();
  let placementLive = false;
  for (const entry of state.entries) {
    if (!entry.imagePath) continue;
    const key = decodeKey(entry.imagePath, thumb.w, thumb.h);
    if (imageKnown(entry.imagePath, thumb.w, thumb.h)) {
      if (imageMode() !== "blocks") {
        if (!placementFor(key)) {
          graphicsTransmit(key, peekImage(entry.imagePath, thumb.w, thumb.h));
        }
        if (placementFor(key)) placementLive = true;
      }
      continue;
    }
    void loadImage(entry.imagePath, thumb.w, thumb.h).then((data) => {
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
      if (imageMode() !== "blocks") {
        if (!placementFor(key)) {
          graphicsTransmit(key, peekImage(state.imagePopup.path, pw, ph, crop));
        }
        if (placementFor(key)) placementLive = true;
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
    mode: state.mode,
    cucodeMode: state.cucodeMode,
    persona: state.persona,
    startScreen: state.startScreen,
    startScreenIndex: state.startScreenIndex,
    personaPick: state.personaPick,
    personaWizard: state.personaWizard,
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
    thinkPick,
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
    confirmChoices: state.confirm?.choices ?? null,
    askUser: state.askUser
      ? { question: state.askUser.question, options: state.askUser.options, index: state.askUser.index }
      : null,
    filePopup: state.filePopup,
    slashPopup: state.slashPopup,
    suggestions: state.filePopup || state.slashPopup ? null : state.suggestions,
    transcript: screenTranscript.render,
    statusNote,
    imagePopup: state.imagePopup,
    tabs: headerTabs(),
    tabScroll,
    sessionTabs: config.extendedSessionView ? sessionViewTabs() : undefined,
    sessionTabScroll,
    sessionPopup: state.sessionPopup,
    modelPopup: state.modelPopup,
    jumpPopup: state.jumpPopup,
    statsRows: state.statsPopup
      ? buildStatsRows({ ...state, providerUrl: config.providerUrl, model: config.model })
      : null,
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

  if (imageMode() === "kitty" && (placementLive || lastKittyLive)) {
    // Images float above the cells, so every frame with a live placement
    // clears and repaints them: row diffs would strand placements when the
    // transcript scrolls. Kitty expands its markers inline. The frame right
    // after the last placement dies repaints once more (lastKittyLive) so
    // the viewport delete retires the picture; from then on kitty frames
    // take the plain row-diff path like every other mode.
    lastKittyLive = placementLive;
    const chunks = [KITTY_DELETE_VIEWPORT, "\x1b[H\x1b[2J"];
    for (let i = 0; i < lines.length; i += 1) {
      chunks.push(rowUpdate(i + 1, expandKittyMarkers(lines[i])));
    }
    pending.push(...chunks);
    lastLines = lines;
    lastRows = r;
    lastCols = c;
  } else if (imageMode() === "sixel" && (placementLive || lastSixelJobs.length > 0)) {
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
    !state.modelPopup &&
    !state.jumpPopup &&
    !state.undoPopup &&
    !state.memoryPopup &&
    !state.confirm &&
    !state.imagePopup &&
    !shellPick &&
    !thinkPick;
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
  // Eviction only has work after the entries moved, and it must wait for the
  // turn to settle: while streaming the revision stays un-acknowledged, so
  // the first quiet frame after the turn still runs the pass.
  if (!state.streaming && state.entriesRev !== lastEvictEntriesRev) {
    lastEvictEntriesRev = state.entriesRev;
    maybeEvict();
  }
}

/**
 * Redraw changed screen lines. Typing usually only changes the input line,
 * so the transcript, header, and status row stay untouched.
 */
export function drawInputOnly(): void {
  drawNow();
}

export function requestRender(): void {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    drawNow();
  }, 20);
}

// Seam for main.ts: the flag lives here (setStatusNote reads and resets it);
// the escape-key handlers still in main.ts flip it through this call.
export function setEscHintShown(on: boolean): void { escHintShown = on; }

// Seam for main.ts cleanup: release the kitty keyboard without writing a
// render-owned flag across the module edge.
export function popKittyKeyboard(): void {
  if (!kittyKeysOn) return;
  process.stdout.write("\u001b[<1u");
  kittyKeysOn = false;
}
