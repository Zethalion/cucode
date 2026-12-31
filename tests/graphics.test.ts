import { describe, expect, test } from "bun:test";
import {
  couldBeReplyPrefix,
  createProbeResult,
  decideMode,
  encodeSixel,
  feedProbeReplies,
  setImageMode,
  setCellPixels,
  previewScale,
  quantizeMedianCut,
} from "../src/plugins/graphics";
import type { PixelData } from "../src/plugins/image";

function solid(w: number, h: number, rgb: [number, number, number]): PixelData {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    rgba[i * 4] = rgb[0];
    rgba[i * 4 + 1] = rgb[1];
    rgba[i * 4 + 2] = rgb[2];
    rgba[i * 4 + 3] = 255;
  }
  return { w, h, origW: w, origH: h, rgba, stride: w * 4 };
}

describe("probe replies", () => {
  test("kitty reply wins and consumes the bytes", () => {
    const res = createProbeResult();
    const rest = feedProbeReplies(res, "\x1b[?1;1u");
    expect(res.kitty).toBe(true);
    expect(res.done).toBe(true);
    expect(rest).toBe("");
    expect(decideMode(res)).toBe("kitty");
  });

  test("kitty reply with supported=0 stays pending", () => {
    const res = createProbeResult();
    feedProbeReplies(res, "\x1b[?1;0u");
    expect(res.kitty).toBe(false);
    expect(res.done).toBe(false);
  });

  test("Windows Terminal replies: DA1 ;4 plus 16t cell size -> sixel", () => {
    const res = createProbeResult();
    let rest = feedProbeReplies(res, "\x1b[?61;4;6;7;14;21;22;23;24;28;32;42c");
    expect(res.sixel).toBe(true);
    expect(res.done).toBe(false); // still waiting for the cell size
    rest += feedProbeReplies(res, "\x1b[6;17;9t");
    expect(rest).toBe("");
    expect(res.cellW).toBe(9);
    expect(res.cellH).toBe(17);
    expect(res.done).toBe(true);
    expect(decideMode(res)).toBe("sixel");
  });

  test("DA1 without ;4 never picks sixel", () => {
    const res = createProbeResult();
    feedProbeReplies(res, "\x1b[?61;6;7;21;22;28c\x1b[6;17;9t");
    expect(res.sixel).toBe(false);
    expect(decideMode(res)).toBe("blocks");
  });

  test("user input survives alongside replies", () => {
    const res = createProbeResult();
    const rest = feedProbeReplies(res, "\x1b[?1;1u\x1b[A");
    expect(rest).toBe("\x1b[A");
  });

  test("reply prefixes are recognized, ordinary input is not", () => {
    expect(couldBeReplyPrefix("\x1b")).toBe(true);
    expect(couldBeReplyPrefix("\x1b[?")).toBe(true);
    expect(couldBeReplyPrefix("\x1b[6;1")).toBe(true);
    expect(couldBeReplyPrefix("\x1bx")).toBe(false);
    expect(couldBeReplyPrefix("a")).toBe(false);
  });
});

describe("previewScale", () => {
  test("blocks fake 1x2 pixels per cell", () => {
    setImageMode("blocks");
    expect(previewScale()).toEqual({ w: 1, h: 2 });
  });

  test("sixel uses the probed cell size", () => {
    setImageMode("sixel");
    setCellPixels(9, 17);
    expect(previewScale()).toEqual({ w: 9, h: 17 });
    setImageMode("blocks");
  });
});

describe("encodeSixel", () => {
  test("single-color image: opentui header, 0-100 palette, one band, ST terminator", () => {
    const six = encodeSixel(solid(2, 2, [255, 0, 0]));
    // DECSGD before q and DECGRA with pixel size, exactly like opentui sends.
    expect(six.startsWith('\x1bP0;1;0q"1;1;2;2')).toBe(true);
    expect(six.endsWith("\x1b\\")).toBe(true);
    // Pure red becomes the only palette entry (index 0), on WT's percent scale.
    expect(six).toContain("#0;2;100;0;0");
    // Two columns fully lit in rows 0-1 -> mask 0b000011 = 3 -> char 66 ('B').
    // Single band: no trailing $ and no - (the band is the last one).
    expect(six).toContain("#0BB\x1b\\");
  });

  test("run-length compression kicks in for 4+ repeats", () => {
    const six = encodeSixel(solid(10, 1, [0, 255, 0]));
    expect(six).toContain("#0!10@\x1b\\"); // single green -> palette index 0, mask 1 -> '@'
  });

  test("two colors produce two palette entries separated by $", () => {
    const img = solid(2, 1, [255, 0, 0]);
    // Make the second pixel yellow (offset 5 = green channel of pixel 1).
    img.rgba[5] = 255;
    const six = encodeSixel(img);
    expect(six).toContain("#0;2;100;0;0");
    expect(six).toContain("#1;2;100;100;0");
    expect(six).toContain("#0@$#1?@\x1b\\"); // $ between planes; ? advances the raster over gaps
  });

  test("bands are separated by - but the last band is not", () => {
    const six = encodeSixel(solid(1, 7, [255, 0, 0])); // 7 rows -> two bands
    expect(six).toContain("#0~-#0@\x1b\\"); // band 1: rows 0-5 (mask 63 -> '~'), band 2 re-declares #0, row 6 (mask 1 -> '@')
  });

  test("tall images split into cell-aligned DCS chunks with their own palettes", () => {
    setCellPixels(10, 20); // bandRows = ceil(48/20) = 3 -> 60 px per band
    const six = encodeSixel(solid(4, 130, [255, 0, 0])); // 130 px -> 3 bands
    expect(six.split("\x1bP").length - 1).toBe(3);
    expect(six).toContain('q"1;1;4;60'); // full bands
    expect(six).toContain('q"1;1;4;10'); // remainder band
    expect(six.split("\x1b\\").length - 1).toBe(3); // each DCS properly terminated
    setCellPixels(9, 17);
  });
});

describe("quantizeMedianCut", () => {
  test("keeps exact colors when few are present", () => {
    const img = solid(2, 1, [255, 0, 0]);
    img.rgba[5] = 255; // yellow second pixel
    const { indices, palette } = quantizeMedianCut(img);
    expect(palette.length).toBe(2);
    expect(palette).toContain(0xff0000);
    expect(palette).toContain(0xffff00);
    expect(indices[0]).not.toBe(indices[1]);
  });

  test("caps at 255 colors and never uses index 255 for opaque pixels", () => {
    const w = 256;
    const h = 2;
    const rgba = new Uint8Array(w * h * 4);
    for (let x = 0; x < w; x += 1) {
      for (let y = 0; y < h; y += 1) {
        const o = (y * w + x) * 4;
        rgba[o] = x;
        rgba[o + 1] = 255 - x;
        rgba[o + 2] = y;
        rgba[o + 3] = 255;
      }
    }
    const { indices, palette } = quantizeMedianCut({ w, h, rgba, stride: w * 4, origW: w, origH: h });
    expect(palette.length).toBe(255);
    for (const i of indices) expect(i).toBeLessThan(255);
  });

  test("transparent pixels get index 255", () => {
    const img = solid(1, 1, [255, 0, 0]);
    img.rgba[3] = 0;
    const { indices } = quantizeMedianCut(img);
    expect(indices[0]).toBe(255);
  });
});
