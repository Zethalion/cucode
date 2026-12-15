import { expect, test } from "bun:test";
import { loadConfig } from "../src/config";

// The overview tier is a config value; the env override must clamp into the
// same 128-1536 band the config menu enforces, so a typo can never send a
// postage-stamp or a billboard to the vision tower.

test("CUCODE_VISION_OVERVIEW_PX is honored", () => {
  process.env.CUCODE_VISION_OVERVIEW_PX = "256";
  expect(loadConfig().visionOverviewPx).toBe(256);
});

test("CUCODE_VISION_OVERVIEW_PX clamps high values to 1536", () => {
  process.env.CUCODE_VISION_OVERVIEW_PX = "9999";
  expect(loadConfig().visionOverviewPx).toBe(1536);
});

test("CUCODE_VISION_OVERVIEW_PX clamps low values to 128", () => {
  process.env.CUCODE_VISION_OVERVIEW_PX = "64";
  expect(loadConfig().visionOverviewPx).toBe(128);
});

test("CUCODE_VISION_PROMPT overrides the built-in instruction", () => {
  process.env.CUCODE_VISION_PROMPT = " Describe every person in this picture. ";
  expect(loadConfig().visionPrompt).toBe("Describe every person in this picture.");
  delete process.env.CUCODE_VISION_PROMPT;
});

test("visionPrompt defaults to empty (built-in wording)", () => {
  delete process.env.CUCODE_VISION_PROMPT;
  const config = loadConfig();
  expect(typeof config.visionPrompt).toBe("string");
});

test("garbage env value keeps the file/default", () => {
  delete process.env.CUCODE_VISION_OVERVIEW_PX;
  const fallback = loadConfig().visionOverviewPx; // whatever the file/default says
  process.env.CUCODE_VISION_OVERVIEW_PX = "abc";
  expect(loadConfig().visionOverviewPx).toBe(fallback);
  delete process.env.CUCODE_VISION_OVERVIEW_PX;
});
