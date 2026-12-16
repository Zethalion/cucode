import { expect, test } from "bun:test";
import { loadConfig, type Config } from "../src/config";
import { applyProfile, listProfiles, profileById, profileForModel } from "../src/modelProfiles";

const MAYA = "deepseek-v4.1-flash-1214";

/** Deterministic pre-profile baseline: ~/.cucode/config.json may be live-tuned. */
function baseConfig(): Config {
  return { ...loadConfig(), modelProfileId: "", compactTriggerTokens: 0, maxReasoningChars: 24_000 };
}
const GSQ = "deepseek-v4.1-flash-uncensored-gsq-rco-iq2_xxs";

test("the ds4-1214 profile matches both 1214 engine families", () => {
  expect(profileForModel(MAYA)?.id).toBe("ds4-1214");
  expect(profileForModel(GSQ)?.id).toBe("ds4-1214");
  expect(profileForModel("qwen3.8-flash-next-iq3_s-abliterated-524k")?.id).toBe("qwen38-next")
;
  expect(profileForModel("")).toBeNull();
});

test("apply writes evidence-backed knobs and stamps the id", () => {
  const config = baseConfig();
  expect(config.compactTriggerTokens).toBe(0);
  expect(applyProfile(config, profileForModel(MAYA))).toBe(true);
  expect(config.modelProfileId).toBe("ds4-1214");
  expect(config.maxReasoningChars).toBe(0);
  expect(config.compactTriggerTokens).toBe(48_000);
  // Applying twice changes nothing: no needless saves or announcements.
  expect(applyProfile(config, profileForModel(MAYA))).toBe(false);
});

test("a later profile change owns its values; clearing keeps them", () => {
  const config = baseConfig();
  applyProfile(config, profileForModel(MAYA));
  expect(applyProfile(config, null)).toBe(true);
  expect(config.modelProfileId).toBe("");
  expect(config.compactTriggerTokens).toBe(48_000);
  expect(applyProfile(config, null)).toBe(false);
});

test("the qwen38-next profile matches the served Qwen id and sets a wide trigger", () => {
  const p = profileForModel("qwen3.8-flash-next-iq3_s-abliterated-524k");
  expect(p?.id).toBe("qwen38-next");
  const config = baseConfig();
  expect(applyProfile(config, p)).toBe(true);
  expect(config.maxReasoningChars).toBe(0);
  expect(config.compactTriggerTokens).toBe(400_000);
  // Maya's tight trigger must return when the engine switches back.
  expect(applyProfile(config, profileForModel(MAYA))).toBe(true);
  expect(config.compactTriggerTokens).toBe(48_000);
});

test("profileById resolves by id and tolerates 'none'", () => {
  expect(profileById("ds4-1214")?.label).toContain("Maya");
  expect(profileById("none")).toBeNull();
  expect(profileById("nope")).toBeNull();
});

test("listProfiles marks the active profile", () => {
  expect(listProfiles("ds4-1214").some((r) => r.startsWith("* ds4-1214"))).toBe(true);
  expect(listProfiles("").every((r) => r.startsWith(" "))).toBe(true);
});
