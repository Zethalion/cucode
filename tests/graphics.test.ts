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
} from "../src/graphics";
import type { PixelData } from "../src/image";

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
    expect(six.startsWith('\x1b_P0;1;0q"1;1;2;2')).toBe(true);
    expect(six.endsWith("\x1b\\")).toBe(true);
    // Pure red quantizes to cube index 5*36 = 180, declared on WT's percent scale.
    expect(six).toContain("#180;2;100;0;0");
    // Two columns fully lit in rows 0-1 -> mask 0b000011 = 3 -> char 66 ('B').
    // Single band: no trailing $ and no - (the band is the last one).
    expect(six).toContain("#180BB\x1b\\");
  });

  test("run-length compression kicks in for 4+ repeats", () => {
    const six = encodeSixel(solid(10, 1, [0, 255, 0]));
    expect(six).toContain("#30!10@\x1b\\"); // green cube index 5*6=30, mask 1 -> '@'
  });

  test("two colors produce two palette entries separated by $", () => {
    const img = solid(2, 1, [255, 0, 0]);
    // Make the second pixel yellow (offset 5 = green channel of pixel 1).
    img.rgba[5] = 255;
    const six = encodeSixel(img);
    expect(six).toContain("#180;2;100;0;0");
    expect(six).toContain("#210;2;100;100;0");
    expect(six).toContain("#180@$#210?@\x1b\\"); // $ between planes; ? advances the raster over gaps
  });

  test("bands are separated by - but the last band is not", () => {
    const six = encodeSixel(solid(1, 7, [255, 0, 0])); // 7 rows -> two bands
    expect(six).toContain("#180~-#180@\x1b\\"); // band 1: rows 0-5 (mask 63 -> '~'), band 2 re-declares #180, row 6 (mask 1 -> '@')
  });
});
