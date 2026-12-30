/**
 * Text measurement and cursor stepping for the input box.
 *
 * Terminals place characters by display column, while JavaScript strings are
 * sequences of UTF-16 code units. The two disagree in three ways, and this
 * module papers over all of them:
 *
 * - astral characters (emoji) span two code units and must never be split;
 * - combining marks and format characters (accents, ZWJ, variation
 *   selectors) render inside the previous character's cell;
 * - East Asian wide characters and emoji occupy two columns.
 *
 * Grapheme clusters come from Intl.Segmenter, so "e" + combining acute is one
 * editable character and a ZWJ family emoji is one too.
 */

const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });

export interface Cluster {
  text: string;
  /** Index of the cluster's first code unit in the source string. */
  start: number;
  /** Index one past the cluster's last code unit. */
  end: number;
}

/** Split `text` into grapheme clusters with their code-unit ranges. */
export function graphemeClusters(text: string): Cluster[] {
  // ASCII fast path: every code unit below 128 is its own grapheme cluster
  // (no combining marks, ZWJ, or surrogates among them), so the Segmenter
  // and the index-pairing pass are pure overhead for plain text.
  let ascii = true;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) >= 128) {
      ascii = false;
      break;
    }
  }
  if (ascii) {
    const out: Cluster[] = [];
    for (let i = 0; i < text.length; i += 1) out.push({ text: text[i], start: i, end: i + 1 });
    return out;
  }
  const segments = Array.from(graphemes.segment(text));
  const out: Cluster[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const start = segments[i].index;
    const end = i + 1 < segments.length ? segments[i + 1].index : text.length;
    out.push({ text: text.slice(start, end), start, end });
  }
  return out;
}

/** Combining marks and format characters render inside the previous cell. */
const ZERO_WIDTH = /[\p{M}\p{Cf}]/u;

/**
 * East Asian Wide/Fullwidth blocks plus the emoji ranges that terminals draw
 * two columns wide (Unicode EastAsianWidth W + the emoji-presentation set).
 * Ambiguous-width characters count as one column, the common default.
 */
const WIDE = new RegExp(
  [
    "[\\u1100-\\u115F\\u2E80-\\u303E\\u3041-\\u33FF\\u3400-\\u4DBF",
    "\\u4E00-\\u9FFF\\uA960-\\uA97F\\uAC00-\\uD7AF\\uF900-\\uFAFF",
    "\\uFE10-\\uFE19\\uFE30-\\uFE6F\\uFF00-\\uFF60\\uFFE0-\\uFFE6",
    "\\u{1F1E6}-\\u{1F1FF}\\u{1F300}-\\u{1F9FF}\\u{1FA70}-\\u{1FAFF}",
    "\\u{20000}-\\u{2FFFD}\\u{30000}-\\u{3FFFD}",
    "\\u{231A}\\u{231B}\\u{2329}\\u{232A}\\u{23E9}-\\u{23EC}\\u{23F0}",
    "\\u{23F3}\\u{25FD}\\u{25FE}\\u{2614}\\u{2615}\\u{2648}-\\u{2653}",
    "\\u{267F}\\u{2693}\\u{26A1}\\u{26AA}\\u{26AB}\\u{26BD}\\u{26BE}",
    "\\u{26C4}\\u{26C5}\\u{26CE}\\u{26D4}\\u{26EA}\\u{26F2}\\u{26F3}",
    "\\u{26F5}\\u{26FA}\\u{26FD}\\u{2705}\\u{270A}\\u{270B}\\u{2728}",
    "\\u{274C}\\u{274E}\\u{2753}-\\u{2755}\\u{2757}\\u{2795}-\\u{2797}",
    "\\u{27B0}\\u{27BF}\\u{2B1B}\\u{2B1C}\\u{2B50}\\u{2B55}]",
  ].join(""),
  "u",
);

/**
 * East Asian Ambiguous characters (±, °, Greek, Cyrillic, arrows, ①, …) are
 * one column in most terminals but two in CJK-locale configurations; the
 * `ambiguousWide` config option flips this table on. Box drawing and block
 * elements (U+2500-U+259F) are deliberately excluded so cucode's own borders
 * and scrollbar keep their single-column layout either way.
 */
const AMBIGUOUS = new RegExp(
  [
    "[\\u00A1\\u00A4\\u00A7-\\u00A8\\u00AA\\u00AD-\\u00B4\\u00B6-\\u00BA\\u00BC-\\u00BF",
    "\\u00C6\\u00D0\\u00D7-\\u00D8\\u00DE-\\u00E1\\u00E6\\u00E8-\\u00EA\\u00EC-\\u00ED",
    "\\u00F0\\u00F2-\\u00F3\\u00F7-\\u00FC\\u00FE\\u0391-\\u03A9\\u03B1-\\u03C9",
    "\\u0401-\\u044F\\u2010-\\u2027\\u2030-\\u205E\\u20A9\\u2100-\\u2189",
    "\\u2190-\\u21FF\\u2200-\\u22BF\\u2460-\\u24FF\\u25A0-\\u25FF\\u2600-\\u26FF",
    "\\u2700-\\u27BF]",
  ].join(""),
  "u",
);

let ambiguousWide = false;

/** Count East Asian Ambiguous characters as two columns (CJK terminals). */
/**
 * Drop C0/C1 control characters (the ones that make terminals ring: BEL, or
 * stray ESC/DCS openers) from text before it reaches the screen. Tab and
 * newline stay; carriage returns fold away. Model and tool output is data,
 * and a bell buried in it must not beep when the transcript is (re)drawn.
 */
export function stripControls(text: string): string {
  return text.replace(/[\x00-\x08\x0b-\x1f\x7f\ufeff]/g, "");
}

export function setAmbiguousWide(on: boolean): void {  ambiguousWide = on;
}

export function isAmbiguousWide(): boolean {
  return ambiguousWide;
}

/** Display columns of a single character: 0, 1, or 2. */
export function charWidth(ch: string): number {
  if (!ch) return 0;
  if (ZERO_WIDTH.test(ch)) return 0;
  if (WIDE.test(ch)) return 2;
  if (ambiguousWide && AMBIGUOUS.test(ch)) return 2;
  return 1;
}

/**
 * Columns a grapheme cluster occupies: the base character decides, the rest
 * (accents, ZWJ-joined members, variation selectors) ride in its cell. A ZWJ
 * family emoji therefore takes the same two columns as a single emoji.
 */
export function clusterWidth(cluster: string): number {
  const base = Array.from(cluster)[0] ?? "";
  return charWidth(base);
}

/** Total display columns of a string. */
export function displayWidth(text: string): number {
  let width = 0;
  for (const cluster of graphemeClusters(text)) width += clusterWidth(cluster.text);
  return width;
}

/**
 * Cursor index after stepping one whole cluster left from `cursor`. A cursor
 * parked mid-cluster snaps to that cluster's start, so backspace and ← always
 * remove or skip complete characters.
 */
export function prevCluster(text: string, cursor: number): number {
  let previous = 0;
  for (const cluster of graphemeClusters(text)) {
    if (cluster.start >= cursor) return previous;
    previous = cluster.start;
  }
  return previous;
}

/** Cursor index after stepping one whole cluster right from `cursor`. */
export function nextCluster(text: string, cursor: number): number {
  for (const cluster of graphemeClusters(text)) {
    if (cluster.end > cursor) return cluster.end;
  }
  return text.length;
}

/** If `cursor` sits inside a cluster, push it to the cluster's end. */
export function snapToCluster(text: string, cursor: number): number {
  for (const cluster of graphemeClusters(text)) {
    if (cluster.start < cursor && cursor < cluster.end) return cluster.end;
    if (cluster.start === cursor) return cursor;
  }
  return cursor;
}

/**
 * Make a raw JSON tool-argument blob readable in the transcript.
 *
 * JSON string values escape newlines as the two-character sequence \n, which
 * reads as noise when the whole argument blob is shown in the chat. Unescape
 * \n and \r\n into real line breaks so multi-line values (file content, shell
 * scripts) render across lines. Literal backslashes are protected first, so a
 * value that genuinely contains "\n" (JSON-escaped as \\n) still displays the
 * two characters \n instead of a spurious line break.
 *
 * Lives here (a zero-import leaf) rather than in ui.ts: tools.ts needs it, and
 * importing ui would drag the whole render/plugin chain into tools' own module
 * evaluation - a cycle that once ran sessions' top-level prompt build while
 * tools.ts sat mid-initialization (TDZ on its const registry).
 */
export function displayToolArguments(raw: string): string {
  return raw
    .replace(/\\\\/g, "\u0000")
    .replace(/\\r\\n|\\n|\\r/g, "\n")
    .replace(/\u0000/g, "\\");
}

