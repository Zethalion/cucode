import { renderTranscript, type Entry } from "../ui";
import type { Config } from "../config";

/**
 * Terminal-to-web bridge. The web server renders transcripts with the very
 * same `renderTranscript` the TUI uses, then converts the SGR escape runs the
 * renderer emits into CSS classes carrying the identical palette: the 16 base
 * and bright colors, and true xterm-256 cube/grayscale values for boxed tool
 * output. One renderer, one palette, two surfaces.
 */

const BASE_HEX: string[] = [
  "#000000", "#af5f5f", "#5faf5f", "#af875f",
  "#5f87af", "#af5faf", "#5fafaf", "#afafaf",
  "#767676", "#d78787", "#d7d75f", "#d7af87",
  "#87afd7", "#d787d7", "#87d7d7", "#d0d0d0",
];

/** xterm-256 color index to hex (system palette). */
export function xterm256Hex(n: number): string {
  if (n < 16) return BASE_HEX[n];
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    const h = v.toString(16).padStart(2, "0");
    return `#${h}${h}${h}`;
  }
  const c = n - 16;
  const r = Math.floor(c / 36) % 6;
  const g = Math.floor(c / 6) % 6;
  const b = c % 6;
  const to = (s: number): string => (s === 0 ? "00" : (55 + s * 40).toString(16).padStart(2, "0"));
  return `#${to(r)}${to(g)}${to(b)}`;
}

const esc = (text: string): string =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

interface Style {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  dim: boolean;
}

const newStyle = (): Style => ({
  fg: null,
  bg: null,
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  dim: false,
});

const styleAttr = (s: Style): string => {
  const parts: string[] = [];
  if (s.bold) parts.push("font-weight:700");
  if (s.italic) parts.push("font-style:italic");
  if (s.underline) parts.push("text-decoration:underline");
  if (s.strike) parts.push("text-decoration:line-through");
  if (s.fg) parts.push(`color:${s.fg}`);
  if (s.bg) parts.push(`background:${s.bg}`);
  if (s.dim && !s.fg) parts.push("opacity:.55");
  return parts.length ? ` style="${parts.join(";")}"` : "";
};

/** Convert one SGR-styled terminal line into one HTML line (pre-formatted). */
export function ansiLineToHtml(line: string): string {
  let out = "";
  let style = newStyle();
  let plain = "";
  const flush = (): void => {
    if (!plain) return;
    const attr = styleAttr(style);
    out += attr ? `<span${attr}>${esc(plain)}</span>` : esc(plain);
    plain = "";
  };
  const re = /\x1b\[([0-9;]*)m/g;
  let at = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    plain += line.slice(at, m.index);
    flush();
    at = m.index + m[0].length;
    const codes = (m[1] || "0").split(";").map((c) => (c === "" ? 0 : Number(c)));
    for (let i = 0; i < codes.length; i += 1) {
      const c = codes[i];
      if (c === 0) style = newStyle();
      else if (c === 1) style.bold = true;
      else if (c === 2) style.dim = true;
      else if (c === 3) style.italic = true;
      else if (c === 4) style.underline = true;
      else if (c === 9) style.strike = true;
      else if (c === 22) {
        style.bold = false;
        style.dim = false;
      } else if (c === 23) style.italic = false;
      else if (c === 24) style.underline = false;
      else if (c === 29) style.strike = false;
      else if (c >= 30 && c <= 37) style.fg = BASE_HEX[c - 30];
      else if (c === 39) style.fg = null;
      else if (c >= 40 && c <= 47) style.bg = BASE_HEX[c - 40];
      else if (c === 49) style.bg = null;
      else if (c >= 90 && c <= 97) style.fg = BASE_HEX[c - 90 + 8];
      else if (c === 100 || c === 107) style.bg = BASE_HEX[c - 100 + 8];
      else if (c === 38 && codes[i + 1] === 5) {
        style.fg = xterm256Hex(codes[i + 2] ?? 0);
        i += 2;
      } else if (c === 48 && codes[i + 1] === 5) {
        style.bg = xterm256Hex(codes[i + 2] ?? 0);
        i += 2;
      } else if (c === 38 && codes[i + 1] === 2) {
        style.fg = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`;
        i += 4;
      } else if (c === 48 && codes[i + 1] === 2) {
        style.bg = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`;
        i += 4;
      }
    }
  }
  plain += line.slice(at);
  flush();
  return out;
}

/** Render transcript entries to HTML lines using the shared TUI renderer. */
export function transcriptToHtml(
  entries: Entry[],
  config: Config,
  width = 110,
): string {
  const lines = renderTranscript(entries, width, config);
  const html = lines
    .map((line) => `<div class="tl">${ansiLineToHtml(line) || "&nbsp;"}</div>`)
    .join("\n");
  return html;
}
