/**
 * Native-pixel image display, protocol ladder in the spirit of opencode's
 * media module: capability probe -> kitty > sixel > half-block fallback.
 *
 * - kitty graphics protocol (ESC_G ...): kitty, WezTerm, ghostty, Konsole.
 *   Images transmit once as cached RGBA (a=t,d=c,f=32, base64 chunks <=4096)
 *   and re-place each frame with a=p,p=1,i=<id>,c=<cols>,r=<rows>; the
 *   terminal scales the bitmap to the cell rectangle.
 * - Sixel (ESC P q ... ESC \): Windows Terminal (DA1 answers `;4`). Sixel
 *   works in pixels, so previews decode at the cell size reported by the
 *   16t query (WT: exactly the virtual grid its sixel renderer uses), which
 *   keeps images aligned to cells.
 * - Neither: truecolor half-block glyphs from image.ts, which work anywhere.
 *
 * The startup probe sends all three queries (`ESC[?u`, `ESC[c`, `ESC[16t`)
 * and swallows only bytes that could begin a reply; any other input ends the
 * probe and replays as keys, so typing is never delayed by the timeout.
 */
import type { PixelData } from "./image";
import { config } from "../config";

export type ImageMode = "blocks" | "kitty" | "sixel";

let mode: ImageMode = "blocks";

export function imageMode(): ImageMode {
  return config.pluginStates?.["media-render"] === false ? "blocks" : mode;
}

export function setImageMode(next: ImageMode): void {
  mode = next;
}

// --- startup probe -------------------------------------------------------------

export const KITTY_QUERY = "\x1b[?u";
export const DA1_QUERY = "\x1b[c";
export const CELL_SIZE_QUERY = "\x1b[16t";

export interface ProbeResult {
  kitty: boolean;
  sixel: boolean;
  cellW: number;
  cellH: number;
  done: boolean;
}

export function createProbeResult(): ProbeResult {
  return { kitty: false, sixel: false, cellW: 0, cellH: 0, done: false };
}

const KITTY_RE = /\x1b\[\?1;(\d+)u/;
const DA1_RE = /\x1b\[\?([\d;]*)c/;
const CELL_RE = /\x1b\[6;(\d+);(\d+)t/;

/**
 * Strip any complete query replies out of raw stdin text, recording what
 * they say. Returns the text that is left over (user input to replay).
 */
export function feedProbeReplies(res: ProbeResult, text: string): string {
  let rest = text.replace(KITTY_RE, (_all, supported: string) => {
    res.kitty = supported !== "0";
    return "";
  });
  rest = rest.replace(DA1_RE, (_all, params: string) => {
    res.sixel = params.split(";").includes("4");
    return "";
  });
  rest = rest.replace(CELL_RE, (_all, height: string, width: string) => {
    res.cellH = Number(height);
    res.cellW = Number(width);
    return "";
  });
  res.done = res.kitty || (res.sixel && res.cellW > 0 && res.cellH > 0);
  return rest;
}

/** True while the buffer could still grow into one of the query replies. */
export function couldBeReplyPrefix(buf: string): boolean {
  return /^\x1b(\[?\??[0-9;]*)?$/.test(buf);
}

export function decideMode(res: ProbeResult): ImageMode {
  if (res.kitty) return "kitty";
  if (res.sixel && res.cellW > 0 && res.cellH > 0) return "sixel";
  return "blocks";
}

// --- cell geometry --------------------------------------------------------------

let cellPx: { w: number; h: number } | null = null;

export function setCellPixels(w: number, h: number): void {
  if (w > 0 && h > 0) cellPx = { w, h };
}

export function cellPixels(): { w: number; h: number } | null {
  return cellPx;
}

/**
 * Pixels per cell that a preview decode should target for the active mode.
 * Blocks fake one pixel per column and two per row; kitty assumes a coarse
 * 4x8 (the terminal rescales to cells anyway); sixel needs the real size.
 */
export function previewScale(): { w: number; h: number } {
  if (mode === "kitty") return { w: KITTY_PX_PER_COL, h: KITTY_PX_PER_ROW };
  if (mode === "sixel") return cellPx ?? { w: 8, h: 16 };
  return { w: 1, h: 2 };
}

// --- kitty protocol -------------------------------------------------------------

/** Delete every image currently in the viewport (cache survives). */
export const KITTY_DELETE_VIEWPORT = "\x1b_Ga=d,d=3\x1b\\";

/** Pixels per cell we decode toward; the terminal scales to the cell rect. */
export const KITTY_PX_PER_COL = 4;
export const KITTY_PX_PER_ROW = 8;

export interface KittyPlacement {
  id: number;
  cols: number;
  rows: number;
}

const placements = new Map<string, KittyPlacement>();
let nextId = 1;
const MAX_CACHED = 24;

export function kittyTransmitFrames(id: number, rgba: Uint8Array): string[] {
  const b64 = Buffer.from(rgba).toString("base64");
  const limit = 4096;
  const out: string[] = [];
  for (let i = 0; i < b64.length; i += limit) {
    const first = i === 0;
    const more = i + limit < b64.length ? 1 : 0;
    // s= (total uncompressed size) is required on the first frame only;
    // continuation frames inherit everything else from it.
    const head = first
      ? `a=t,d=c,f=32,i=${id},s=${rgba.length},m=${more}`
      : `a=t,i=${id},m=${more}`;
    out.push(`\x1b_G${head}${b64.slice(i, i + limit)}\x1b\\`);
  }
  return out;
}

export function kittyRecord(key: string, pxW: number, pxH: number): KittyPlacement {
  const cols = Math.max(1, Math.round(pxW / KITTY_PX_PER_COL));
  const rows = Math.max(1, Math.round(pxH / KITTY_PX_PER_ROW));
  const p = { id: nextId++, cols, rows };
  placements.set(key, p);
  evictOldest(placements, (old) => `\x1b_Ga=d,i=${old.id},d=2\x1b\\`);
  return p;
}

export function kittyPlacement(key: string): KittyPlacement | null {
  return placements.get(key) ?? null;
}

// --- sixel protocol --------------------------------------------------------------

interface SixelPlacement extends KittyPlacement {
  bands: string[];
  bandRows: number;
}

const sixels = new Map<string, SixelPlacement>();
const sixelsById = new Map<number, SixelPlacement>();

/**
 * Median-cut quantization to at most 255 palette colors (index 255 is
 * reserved for transparent pixels, matching opentui). Returns per-pixel
 * palette indices plus the palette as packed 0xRRGGBB numbers.
 */
export function quantizeMedianCut(img: PixelData, maxColors = 255): { indices: Uint8Array; palette: number[] } {
  const { w, h, rgba, stride } = img;
  const counts = new Map<number, number>();
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = y * stride + x * 4;
      if (rgba[o + 3] < 128) continue;
      const key = (rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2];
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  const colors = [...counts.keys()];
  const weight = (i: number) => counts.get(colors[i]) ?? 1;
  let boxes: number[][] = colors.length ? [colors.map((_, i) => i)] : [];
  while (boxes.length < Math.min(maxColors, colors.length)) {
    let best = -1;
    let bestRange = 0;
    let bestAxis = 0;
    for (let b = 0; b < boxes.length; b += 1) {
      if (boxes[b].length < 2) continue;
      for (let axis = 0; axis < 3; axis += 1) {
        const shift = 16 - axis * 8;
        let lo = 255;
        let hi = 0;
        for (const i of boxes[b]) {
          const v = (colors[i] >>> shift) & 255;
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
        if (hi - lo > bestRange) {
          bestRange = hi - lo;
          best = b;
          bestAxis = axis;
        }
      }
    }
    if (best < 0) break;
    const box = boxes[best];
    const shift = 16 - bestAxis * 8;
    box.sort((a, b) => ((colors[a] >>> shift) & 255) - ((colors[b] >>> shift) & 255) || weight(a) - weight(b));
    const total = box.reduce((s, i) => s + weight(i), 0);
    let acc = 0;
    let split = 0;
    for (let i = 0; i < box.length - 1; i += 1) {
      acc += weight(box[i]);
      split = i;
      if (acc > total / 2) break;
    }
    boxes.splice(best, 1, box.slice(0, split + 1), box.slice(split + 1));
  }
  const palette: number[] = [];
  const index = new Map<number, number>();
  for (const box of boxes) {
    let r = 0;
    let g = 0;
    let b = 0;
    let tw = 0;
    for (const i of box) {
      const c = colors[i];
      const wt = weight(i);
      r += ((c >> 16) & 255) * wt;
      g += ((c >> 8) & 255) * wt;
      b += (c & 255) * wt;
      tw += wt;
    }
    const rgb = (Math.round(r / tw) << 16) | (Math.round(g / tw) << 8) | Math.round(b / tw);
    for (const i of box) index.set(colors[i], palette.length);
    palette.push(rgb);
  }
  const indices = new Uint8Array(w * h).fill(255);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = y * stride + x * 4;
      if (rgba[o + 3] < 128) continue;
      indices[y * w + x] = index.get((rgba[o] << 16) | (rgba[o + 1] << 8) | rgba[o + 2]) ?? 0;
    }
  }
  return { indices, palette };
}

/**
 * Encode pixels as sixel DCS chunks, matching the byte format opentui (and
 * therefore opencode) sends to Windows Terminal, which is strict about it:
 * a real DCS (`ESC P`, not `ESC _ P`), DECSGD `0;1;0` before the `q`,
 * DECGRA `"1;1;<W>;<H>` with the pixel size, and palette colors on WT's
 * 0-100 percent scale (ColorFromRGB100). Sixel allows at most 255 palette
 * colors per image, so tall images are split into horizontal bands of
 * ~48 px (cell-aligned) - each band is its own DCS with its own median-cut
 * palette, giving effectively true color across the whole image. Bands are
 * painted at `row + i * bandRows` by drawNow. Opaque output: the decode
 * step composites alpha over black.
 */
export const SIXEL_BAND_PX = 48;

export function encodeSixelBands(img: PixelData): { bands: string[]; bandRows: number } {
  const ch = cellPx?.h ?? 16;
  const bandRows = Math.max(1, Math.ceil(SIXEL_BAND_PX / ch));
  const bandH = bandRows * ch;
  const bands: string[] = [];
  for (let y0 = 0; y0 < img.h; y0 += bandH) {
    const hh = Math.min(bandH, img.h - y0);
    bands.push(encodeSixelRegion(img, y0, hh));
  }
  return { bands, bandRows };
}

function encodeSixelRegion(img: PixelData, yOffset: number, h: number): string {
  const { w, stride } = img;
  const view: PixelData = { ...img, h, rgba: img.rgba.subarray(yOffset * stride) };
  const { indices, palette } = quantizeMedianCut(view);
  let bands = "";
  for (let y0 = 0; y0 < h; y0 += 6) {
    const masks = new Map<number, Uint8Array>();
    for (let dy = 0; dy < 6; dy += 1) {
      const y = y0 + dy;
      if (y >= h) break;
      for (let x = 0; x < w; x += 1) {
        const idx = indices[y * w + x];
        if (idx === 255) continue;
        let m = masks.get(idx);
        if (!m) {
          m = new Uint8Array(w);
          masks.set(idx, m);
        }
        m[x] |= 1 << dy;
      }
    }
    let firstPlane = true;
    for (const idx of [...masks.keys()].sort((a, b) => a - b)) {
      const m = masks.get(idx)!;
      if (!firstPlane) bands += "$";
      firstPlane = false;
      // Trailing empty columns are dropped; interior gaps emit '?' (mask 0)
      // so the raster advances — each plane restarts at column 0.
      let last = w - 1;
      while (last >= 0 && !m[last]) last -= 1;
      let run = "";
      let x = 0;
      while (x <= last) {
        const mask = m[x];
        let n = 1;
        while (x + n <= last && m[x + n] === mask) n += 1;
        const ch = String.fromCharCode(63 + mask);
        run += n >= 4 ? `!${n}${ch}` : ch.repeat(n);
        x += n;
      }
      bands += `#${idx}${run}`;
    }
    if (y0 + 6 < h) bands += "-";
  }
  let pal = "";
  for (let i = 0; i < palette.length; i += 1) {
    const c = palette[i];
    const r = Math.round((((c >> 16) & 255) * 100) / 255);
    const g = Math.round((((c >> 8) & 255) * 100) / 255);
    const b = Math.round(((c & 255) * 100) / 255);
    pal += `#${i};2;${r};${g};${b}`;
  }
  return `\x1bP0;1;0q"1;1;${w};${h}${pal}${bands}\x1b\\`;
}

/** All bands concatenated; each is a self-contained DCS. */
export function encodeSixel(img: PixelData): string {
  return encodeSixelBands(img).bands.join("");
}

export function sixelRecord(key: string, img: PixelData): SixelPlacement {
  const cw = cellPx?.w ?? 8;
  const ch = cellPx?.h ?? 16;
  const { bands, bandRows } = encodeSixelBands(img);
  const p: SixelPlacement = {
    id: nextId++,
    cols: Math.max(1, Math.ceil(img.w / cw)),
    rows: Math.max(1, Math.ceil(img.h / ch)),
    bands,
    bandRows,
  };
  sixels.set(key, p);
  sixelsById.set(p.id, p);
  evictOldest(sixels, (old) => {
    sixelsById.delete(old.id);
    return "";
  });
  return p;
}

export function sixelPlacement(key: string): SixelPlacement | null {
  return sixels.get(key) ?? null;
}

export function sixelData(id: number): SixelPlacement | null {
  return sixelsById.get(id) ?? null;
}

// --- shared placement plumbing ----------------------------------------------------

function evictOldest<T>(map: Map<string, T>, cleanup: (old: T) => string): void {
  while (map.size > MAX_CACHED) {
    const first = map.entries().next().value as [string, T];
    map.delete(first[0]);
    const esc = cleanup(first[1]);
    if (esc) process.stdout.write(esc);
  }
}

/** Placement for a decoded preview key, whichever protocol recorded it. */
export function placementFor(key: string): KittyPlacement | null {
  return placements.get(key) ?? sixels.get(key) ?? null;
}

/**
 * Zero-width marker embedded in a rendered line at the image's top-left cell.
 * drawNow consumes it: kitty expands it into a placement escape inline, sixel
 * collects it and paints the DCS after the frame's text (so printed spaces
 * can never overwrite the image).
 */
export function kittyMarker(p: KittyPlacement): string {
  return `\x01K${p.id};${p.cols};${p.rows}\x01`;
}

const MARKER_RE = /\x01K(\d+);(\d+);(\d+)\x01/g;

export function expandKittyMarkers(line: string): string {
  return line.replace(MARKER_RE, (_all, id, cols, rows) =>
    `\x1b_Ga=p,p=1,i=${id},c=${cols},r=${rows}\x1b\\`,
  );
}

/** Strip sixel markers from a line, recording where they sat (col 2 = inside the box border). */
export function collectSixelMarkers(
  line: string,
  row: number,
  out: { row: number; id: number }[],
): string {
  return line.replace(MARKER_RE, (_all, id) => {
    out.push({ row, id: Number(id) });
    return "";
  });
}

/** Free viewport images and the transmission cache (quit cleanup). */
export function graphicsCleanup(): void {
  if (mode === "kitty") {
    let out = KITTY_DELETE_VIEWPORT;
    for (const p of placements.values()) out += `\x1b_Ga=d,i=${p.id},d=2\x1b\\`;
    process.stdout.write(out);
  }
  placements.clear();
  sixels.clear();
  sixelsById.clear();
}
