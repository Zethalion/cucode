/**
 * Native-pixel image display via the kitty graphics protocol.
 *
 * Inspired by opencode's media module (capability probe -> protocol ladder ->
 * blocks fallback): Windows Terminal 1.22+ and every modern terminal (kitty,
 * WezTerm, ghostty, Konsole) implement the kitty graphics protocol, which
 * paints real screen pixels over a rectangle of cells instead of faking them
 * with half-block glyphs. When the startup probe gets no reply (tmux, older
 * terminals) cucode keeps the half-block renderer from image.ts.
 *
 * Flow: probe `ESC[?u` -> reply `ESC[?1;1u` means supported. Images are
 * transmitted once as cached RGBA (a=t,d=c,f=32, chunked base64 <=4096 chars
 * per the protocol limit) and then placed each frame with a tiny
 * `a=p,p=1,i=<id>,c=<cols>,r=<rows>` escape; the terminal scales the bitmap
 * to the cell rectangle, so alignment never depends on guessing font metrics.
 * Every frame starts with `a=d,d=3` (clear viewport images) because the
 * row-diff renderer may move an image to different rows.
 */

export type ImageMode = "blocks" | "kitty";

let mode: ImageMode = "blocks";

export function imageMode(): ImageMode {
  return mode;
}

export function setImageMode(next: ImageMode): void {
  mode = next;
}

/** Graphics capability query; supporting terminals answer `ESC[?1;1u`. */
export const KITTY_QUERY = "\x1b[?u";

/** Delete every image currently in the viewport (cache survives). */
export const KITTY_DELETE_VIEWPORT = "\x1b_Ga=d,d=3\x1b\\";

const REPLY_RE = /\x1b\[\?1;(\d+)u/;

/**
 * Pull a capability reply out of raw stdin text. Returns null when the text
 * holds no (complete) reply, so the caller can keep buffering.
 */
export function parseKittyReply(
  text: string,
): { supported: boolean; rest: string } | null {
  const m = REPLY_RE.exec(text);
  if (!m) return null;
  return {
    supported: m[1] !== "0",
    rest: text.slice(0, m.index) + text.slice(m.index + m[0].length),
  };
}

// --- transmission cache -------------------------------------------------------

export interface KittyPlacement {
  id: number;
  cols: number;
  rows: number;
}

// decode key (image.ts cacheKey) -> placement; insertion order = eviction order.
const placements = new Map<string, KittyPlacement>();
let nextId = 1;
const MAX_CACHED = 24;

/** Pixels per cell we decode toward; the terminal scales to the cell rect. */
export const KITTY_PX_PER_COL = 4;
export const KITTY_PX_PER_ROW = 8;

export function kittyCellSize(pxW: number, pxH: number): { cols: number; rows: number } {
  return {
    cols: Math.max(1, Math.round(pxW / KITTY_PX_PER_COL)),
    rows: Math.max(1, Math.round(pxH / KITTY_PX_PER_ROW)),
  };
}

/** Escape frames transmitting `rgba` as cached f=32 data under a fresh id. */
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

/** Remember a transmitted image so the renderer can place it by key. */
export function kittyRecord(key: string, pxW: number, pxH: number): KittyPlacement {
  const { cols, rows } = kittyCellSize(pxW, pxH);
  const p = { id: nextId++, cols, rows };
  placements.set(key, p);
  while (placements.size > MAX_CACHED) {
    const [oldKey, old] = placements.entries().next().value as [string, KittyPlacement];
    placements.delete(oldKey);
    // Drop the cached image from the terminal too.
    process.stdout.write(`\x1b_Ga=d,i=${old.id},d=2\x1b\\`);
  }
  return p;
}

export function kittyPlacement(key: string): KittyPlacement | null {
  return placements.get(key) ?? null;
}

/**
 * Zero-width marker embedded in a rendered line at the image's top-left cell.
 * drawNow expands it into the placement escape right before writing, so the
 * width-aware line machinery never has to measure the escape itself.
 */
export function kittyMarker(p: KittyPlacement): string {
  return `\x01K${p.id};${p.cols};${p.rows}\x01`;
}

export function expandKittyMarkers(line: string): string {
  return line.replace(/\x01K(\d+);(\d+);(\d+)\x01/g, (_all, id, cols, rows) =>
    `\x1b_Ga=p,p=1,i=${id},c=${cols},r=${rows}\x1b\\`,
  );
}

/** Free viewport images and the transmission cache (quit cleanup). */
export function kittyCleanup(): void {
  if (mode !== "kitty") return;
  let out = KITTY_DELETE_VIEWPORT;
  for (const p of placements.values()) out += `\x1b_Ga=d,i=${p.id},d=2\x1b\\`;
  placements.clear();
  process.stdout.write(out);
}
