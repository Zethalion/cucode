import { describe, expect, test } from "bun:test";
import {
  formatImageStats,
  imageCropFor,
  isImagePath,
  renderHalfBlocks,
  statsFromPixels,
  type PixelData,
} from "../src/plugins/image";

function img(w: number, h: number, pixels: number[][]): PixelData {
  const rgba = new Uint8Array(w * h * 4);
  pixels.forEach(([r, g, b, a], i) => {
    rgba[i * 4] = r;
    rgba[i * 4 + 1] = g;
    rgba[i * 4 + 2] = b;
    rgba[i * 4 + 3] = a;
  });
  return { w, h, origW: w, origH: h, rgba, stride: w * 4 };
}

describe("isImagePath", () => {
  test("recognizes image extensions case-insensitively", () => {
    expect(isImagePath("a.png")).toBe(true);
    expect(isImagePath("dir/photo.JPG")).toBe(true);
    expect(isImagePath("icon.ico")).toBe(true);
    expect(isImagePath("scan.TIFF")).toBe(true);
  });
  test("rejects text files", () => {
    expect(isImagePath("main.ts")).toBe(false);
    expect(isImagePath("notes.md")).toBe(false);
    expect(isImagePath("archive.zip")).toBe(false);
  });
});

describe("renderHalfBlocks", () => {
  test("two pixel rows collapse into one ▀ row with fg=top bg=bottom", () => {
    // Pixels are row-major: top row = red, blue; bottom row = green, white.
    const lines = renderHalfBlocks(
      img(2, 2, [
        [255, 0, 0, 255],
        [0, 0, 255, 255],
        [0, 255, 0, 255],
        [255, 255, 255, 255],
      ]),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("\x1b[38;2;255;0;0m\x1b[48;2;0;255;0m▀");
    expect(lines[0]).toContain("\x1b[38;2;0;0;255m\x1b[48;2;255;255;255m▀");
    expect(lines[0].endsWith("\x1b[0m")).toBe(true);
  });

  test("odd height pads the bottom half with black", () => {
    const lines = renderHalfBlocks(img(1, 1, [[10, 20, 30, 255]]));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("\x1b[38;2;10;20;30m\x1b[48;2;0;0;0m▀");
  });

  test("renders raw channels; alpha compositing happens at decode time", () => {
    const lines = renderHalfBlocks(
      img(1, 1, [[200, 100, 50, 128]]),
    );
    expect(lines[0]).toContain("\x1b[38;2;200;100;50m");
  });
});

describe("imageCropFor", () => {
  test("zoom 1 shows the whole image", () => {
    const v = imageCropFor(4080, 3060, 1, 2040, 1530);
    expect({ x: v.x, y: v.y, w: v.w, h: v.h }).toEqual({ x: 0, y: 0, w: 4080, h: 3060 });
  });

  test("zoom 2 crops a half-size region around the center", () => {
    const v = imageCropFor(4080, 3060, 2, 2040, 1530);
    expect({ x: v.x, y: v.y, w: v.w, h: v.h }).toEqual({ x: 1020, y: 765, w: 2040, h: 1530 });
  });

  test("the crop is clamped inside the source near the edges", () => {
    const v = imageCropFor(1000, 800, 4, 0, 0);
    expect(v.x).toBe(0);
    expect(v.y).toBe(0);
    expect(v.x + v.w).toBeLessThanOrEqual(1000);
    expect(v.y + v.h).toBeLessThanOrEqual(800);
    const right = imageCropFor(1000, 800, 4, 99999, 99999);
    expect(right.x + right.w).toBe(1000);
    expect(right.y + right.h).toBe(800);
  });

  test("zoom is clamped to [1, 32] and the crop never drops below 1px", () => {
    expect(imageCropFor(100, 100, 100, 50, 50).w).toBe(3); // 32x max: round(100/32)
    expect(imageCropFor(100, 100, 0.2, 50, 50).w).toBe(100); // min 1x
    expect(imageCropFor(1, 1, 32, 0.5, 0.5)).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
  });

  test("panning round-trips through the returned clamped center", () => {
    let v = imageCropFor(1000, 800, 2, 500, 400);
    for (let i = 0; i < 20; i += 1) v = imageCropFor(1000, 800, 2, v.cx + 100, v.cy);
    expect(v.x + v.w).toBe(1000); // pinned to the right edge, not past it
    expect(Number.isFinite(v.cx)).toBe(true);
  });
});

describe("statsFromPixels", () => {
  test("solid image: one color bucket, exact brightness and average", () => {
    const s = statsFromPixels(img(2, 2, [[10, 10, 10, 255], [10, 10, 10, 255], [10, 10, 10, 255], [10, 10, 10, 255]]), 2048);
    expect(s.buckets).toBe(1);
    expect(s.brightness).toBe(10);
    expect(s.avgColor).toBe("#0a0a0a");
    // The bucket representative is the 4-bit bucket center, not the exact hue.
    expect(s.colors[0]).toEqual({ hex: "#000000", share: 100 });
    expect(s.bytes).toBe(2048);
  });

  test("two-tone image reports both colors with their shares", () => {
    const s = statsFromPixels(img(2, 1, [[255, 0, 0, 255], [0, 0, 255, 255]]), 100);
    expect(s.buckets).toBe(2);
    const red = s.colors.find((c) => c.hex === "#ff0000");
    const blue = s.colors.find((c) => c.hex === "#0000ff");
    expect(red?.share).toBe(50);
    expect(blue?.share).toBe(50);
  });

  test("brightness follows the luma weights, not the raw channel mean", () => {
    // Pure green is dark to the eye (luma weight 0.7152) yet has a high G mean.
    const s = statsFromPixels(img(1, 1, [[0, 255, 0, 255]]), 1);
    expect(s.brightness).toBe(Math.round(0.7152 * 255));
    expect(s.avgColor).toBe("#00ff00");
  });
});

describe("formatImageStats", () => {
  test("summarizes dimensions, size, brightness and palette", () => {
    const s = statsFromPixels(img(2, 2, [[0, 0, 0, 255], [0, 0, 0, 255], [0, 0, 0, 255], [128, 128, 128, 255]]), 2048);
    const line = formatImageStats(s, "PNG");
    expect(line).toContain("2x2 PNG");
    expect(line).toContain("2 KB");
    expect(line).toContain("aspect 1:1");
    expect(line).toContain("dark");
    expect(line).toContain("#000000");
  });
});
