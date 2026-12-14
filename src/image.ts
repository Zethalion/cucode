/**
 * Image previews for the chat.
 *
 * `Bun.Image` cannot decode on this Windows build (everything comes back
 * -1x-1), so pixel data comes from PowerShell's System.Drawing: the image is
 * decoded and scaled to a pixel budget in one ~0.4s subprocess call, cached
 * by path+mtime+size, and rendered into the terminal as half-block
 * truecolor text (▀ with the top pixel as foreground and the bottom pixel as
 * background) — one pixel per half cell, which works in any truecolor
 * terminal, unlike sixel or the kitty protocol.
 */

import { statSync } from "node:fs";

const IMAGE_EXT = /\.(png|jpe?g|gif|bmp|webp|ico|tiff?)$/i;

export function isImagePath(path: string): boolean {
  return IMAGE_EXT.test(path);
}

export interface PixelData {
  /** Scaled size in pixels (the thumbnail/preview resolution). */
  w: number;
  h: number;
  /** Original image size in pixels. */
  origW: number;
  origH: number;
  /** RGBA bytes, row-major, `stride` bytes per row. */
  rgba: Uint8Array;
  stride: number;
}

/** A source-pixel region to display instead of the whole image (zoomed preview). */
export interface ImageCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Zoom/pan geometry, in the spirit of opencode's viewer: zoom 1 shows the
 * whole image; higher zoom crops a source-shaped region of 1/zoom the size
 * around (cx, cy), clamped inside the source so the crop never runs off the
 * edge. Re-decoding the crop at the same pixel budget is what makes zooming
 * actually reveal detail — the terminal stays the size, the source shrinks.
 * Returns the clamped center too, so repeated pans round-trip at the edges.
 */
export function imageCropFor(
  origW: number,
  origH: number,
  zoom: number,
  cx: number,
  cy: number,
): ImageCrop & { cx: number; cy: number } {
  const z = Math.min(32, Math.max(1, zoom));
  const w = Math.max(1, Math.min(origW, Math.round(origW / z)));
  const h = Math.max(1, Math.min(origH, Math.round(origH / z)));
  const x = Math.max(0, Math.min(Math.round(cx - w / 2), origW - w));
  const y = Math.max(0, Math.min(Math.round(cy - h / 2), origH - h));
  return { x, y, w, h, cx: x + w / 2, cy: y + h / 2 };
}

// null value = decode attempted and failed (prevents retry storms per draw).
const cache = new Map<string, PixelData | null>();
const inflight = new Map<string, Promise<PixelData | null>>();

/** Pixel budget for the in-chat thumbnail (half-blocks: 1px per column, 2 per row). */
export const IMAGE_THUMB_W = 64;
export const IMAGE_THUMB_H = 32;

function cacheKey(path: string, maxW: number, maxH: number, crop?: ImageCrop | null): string {
  let mtime = 0;
  try {
    mtime = statSync(path).mtimeMs;
  } catch {
    // missing file: key on the path alone
  }
  const c = crop ? `|${crop.x},${crop.y},${crop.w},${crop.h}` : "";
  return `${path}|${mtime}|${maxW}x${maxH}${c}`;
}

/** Stable identity of a decoded variant; used to key graphics placements. */
export function decodeKey(path: string, maxW: number, maxH: number, crop?: ImageCrop | null): string {
  return cacheKey(path, maxW, maxH, crop);
}

function buildScript(path: string, maxW: number, maxH: number, crop?: ImageCrop | null): string {
  const p = path.replace(/'/g, "''");
  const src = crop
    ? `$srcX = ${crop.x}; $srcY = ${crop.y}; $srcW = ${crop.w}; $srcH = ${crop.h}`
    : "$srcX = 0; $srcY = 0; $srcW = $w; $srcH = $h";
  return `Add-Type -AssemblyName System.Drawing
try {
  $img = [System.Drawing.Image]::FromFile('${p}')
  $w = $img.Width; $h = $img.Height
  ${src}
  $scale = [Math]::Min(${maxW} / $srcW, ${maxH} / $srcH)
  if ($scale -gt 1) { $scale = 1 }
  $tw = [Math]::Max(1, [int][Math]::Round($srcW * $scale))
  $th = [Math]::Max(1, [int][Math]::Round($srcH * $scale))
  $bmp = New-Object System.Drawing.Bitmap $tw, $th, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $dest = New-Object System.Drawing.Rectangle 0, 0, $tw, $th
  $g.DrawImage($img, $dest, [single]$srcX, [single]$srcY, [single]$srcW, [single]$srcH, [System.Drawing.GraphicsUnit]::Pixel)
  $g.Dispose()
  $rect = New-Object System.Drawing.Rectangle 0, 0, $tw, $th
  $data = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $stride = $data.Stride
  $bytes = New-Object byte[] ($stride * $th)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $bytes, 0, $bytes.Length)
  $bmp.UnlockBits($data)
  $bmp.Dispose(); $img.Dispose()
  "$tw $th $w $h $stride"
  [Convert]::ToBase64String($bytes)
} catch {
  "ERROR $($_.Exception.Message)"
}`;
}

async function runShell(exe: string, script: string): Promise<string | null> {
  try {
    const proc = Bun.spawn(
      [exe, "-NoProfile", "-NonInteractive", "-EncodedCommand",
        Buffer.from(script, "utf16le").toString("base64")],
      { stdout: "pipe", stderr: "ignore" },
    );
    const [text, code] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    return code === 0 ? text : null;
  } catch {
    return null;
  }
}

async function decode(path: string, maxW: number, maxH: number, crop?: ImageCrop | null): Promise<PixelData | null> {
  const script = buildScript(path, maxW, maxH, crop);
  for (const exe of ["pwsh", "powershell.exe"]) {
    const out = await runShell(exe, script);
    if (!out) continue;
    const nl = out.indexOf("\n");
    if (nl < 0) continue;
    const header = out.slice(0, nl).trim();
    if (header.startsWith("ERROR")) return null;
    const parts = header.split(" ").map(Number);
    const [tw, th, ow, oh, stride] = parts;
    if (!tw || !th || !stride) continue;
    const b64 = out.slice(nl + 1).trim();
    const raw = Buffer.from(b64, "base64");
    if (raw.length < stride * th) continue;
    // Format32bppArgb is B,G,R,A in memory; convert to R,G,B,A.
    const rgba = new Uint8Array(tw * th * 4);
    for (let y = 0; y < th; y += 1) {
      for (let x = 0; x < tw; x += 1) {
        const s = y * stride + x * 4;
        const d = (y * tw + x) * 4;
        const a = raw[s + 3];
        // Composite over black so transparent PNGs read cleanly.
        rgba[d] = (raw[s + 2] * a) >> 8;
        rgba[d + 1] = (raw[s + 1] * a) >> 8;
        rgba[d + 2] = (raw[s] * a) >> 8;
        rgba[d + 3] = 255;
      }
    }
    return { w: tw, h: th, origW: ow || tw, origH: oh || th, rgba, stride: tw * 4 };
  }
  return null;
}

/** Kick off (or reuse) a decode. Resolves null when the image cannot be read. */
export function loadImage(path: string, maxW: number, maxH: number, crop?: ImageCrop | null): Promise<PixelData | null> {
  const key = cacheKey(path, maxW, maxH, crop);
  const hit = cache.get(key);
  if (hit) return Promise.resolve(hit);
  const fly = inflight.get(key);
  if (fly) return fly;
  const p = decode(path, maxW, maxH, crop).then(
    (data) => {
      inflight.delete(key);
      cache.set(key, data);
      return data;
    },
    () => {
      inflight.delete(key);
      cache.set(key, null);
      return null;
    },
  );
  inflight.set(key, p);
  return p;
}

/** Synchronous cache peek used by the renderer; null means "not ready yet". */
export function peekImage(path: string, maxW: number, maxH: number, crop?: ImageCrop | null): PixelData | null {
  return cache.get(cacheKey(path, maxW, maxH, crop)) ?? null;
}

/** True once a decode for this key resolved (success or failure): no need to kick another. */
export function imageKnown(path: string, maxW: number, maxH: number, crop?: ImageCrop | null): boolean {
  return cache.has(cacheKey(path, maxW, maxH, crop));
}

function pixel(img: PixelData, x: number, y: number): [number, number, number] {
  const o = y * img.stride + x * 4;
  return [img.rgba[o], img.rgba[o + 1], img.rgba[o + 2]];
}

/**
 * Render pixels as half-block truecolor rows: each output line covers two
 * pixel rows, one pixel per column. The caller sizes the decode so `img.w`
 * already fits the available columns.
 */
export function renderHalfBlocks(img: PixelData): string[] {
  const out: string[] = [];
  for (let y = 0; y < img.h; y += 2) {
    let line = "";
    for (let x = 0; x < img.w; x += 1) {
      const [tr, tg, tb] = pixel(img, x, y);
      const [br, bg, bb] = y + 1 < img.h ? pixel(img, x, y + 1) : [0, 0, 0];
      line += `\x1b[38;2;${tr};${tg};${tb}m\x1b[48;2;${br};${bg};${bb}m\u2580`;
    }
    out.push(`${line}\x1b[0m`);
  }
  return out;
}
