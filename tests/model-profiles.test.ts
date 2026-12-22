import { expect, test } from "bun:test";
import { compactTriggerTokensFor, loadConfig, type Config } from "../src/config";
import { applyProfile, dsmlDialectFor, dsmlWireEnabled, listProfiles, profileById, profileForModel, reconcileProfile, toolParserFor } from "../src/modelProfiles";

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
  expect(config.compactTriggerTokens).toBe(0);
  // Applying twice changes nothing: no needless saves or announcements.
  expect(applyProfile(config, profileForModel(MAYA))).toBe(false);
});

test("ds4-1214 compaction follows the configured percent rule, not an absolute pin", () => {
  const config = { ...baseConfig(), maxContext: 262_144, contextReserve: 2048, compactTriggerPercent: 90 };
  expect(applyProfile(config, profileForModel(MAYA))).toBe(true);
  expect(config.compactTriggerTokens).toBe(0);
  expect(compactTriggerTokensFor(config)).toBe(Math.min(Math.floor((262_144 * 90) / 100), 262_144 - 2048));
});

test("a later profile change owns its values; clearing keeps them", () => {
  const config = baseConfig();
  applyProfile(config, profileForModel(MAYA));
  expect(applyProfile(config, null)).toBe(true);
  expect(config.modelProfileId).toBe("");
  expect(config.compactTriggerTokens).toBe(0);
  expect(applyProfile(config, null)).toBe(false);
});

test("startup auto-bind fills an undecided slot and respects recorded decisions", () => {
  // The gap this closes: config already carries a profile-bearing id (set by
  // hand, or finalized before the profile existed) and never went through
  // the adopt path, so the profile sat inert while the model matched it.
  const config = { ...baseConfig(), model: "qwen3.8-flash-next-iq3_s-abliterated-524k" };
  expect(reconcileProfile(config)?.id).toBe("qwen38-next");
  expect(config.modelProfileId).toBe("qwen38-next");
  expect(config.temperature).toBe(0.6);
  expect(config.topK).toBe(20);
  // The bound id is now a recorded state: a second reconcile touches nothing.
  expect(reconcileProfile(config)).toBeNull();
  // "none" is a recorded opt-out, not an empty slot.
  const opted = { ...baseConfig(), model: config.model, modelProfileId: "none" };
  expect(reconcileProfile(opted)).toBeNull();
  expect(opted.modelProfileId).toBe("none");
  // A hand-chosen profile on another model is never switched.
  const other = { ...baseConfig(), model: config.model, modelProfileId: "gemma4-26b" };
  expect(reconcileProfile(other)).toBeNull();
  expect(other.modelProfileId).toBe("gemma4-26b");
  // Undecided slot, unprofiled model: nothing to bind.
  const bare = { ...baseConfig(), model: "some-random-llama" };
  expect(reconcileProfile(bare)).toBeNull();
  expect(bare.modelProfileId).toBe("");
});

test("the qwen38-next profile matches the served Qwen id and sets a wide trigger", () => {
  const p = profileForModel("qwen3.8-flash-next-iq3_s-abliterated-524k");
  expect(p?.id).toBe("qwen38-next");
  const config = baseConfig();
  expect(applyProfile(config, p)).toBe(true);
  expect(config.maxReasoningChars).toBe(0);
  expect(config.temperature).toBe(0.6);
  expect(config.topP).toBe(0.95);
  expect(config.compactTriggerTokens).toBe(400_000);
  // Switching back to Maya clears the absolute pin so the configured percent
  // window rule governs the compaction trigger.
  expect(applyProfile(config, profileForModel(MAYA))).toBe(true);
  expect(config.compactTriggerTokens).toBe(0);
});

test("the gemma4-26b profile matches 26B ids and applies card sampling", () => {
  const p = profileForModel("gemma-4-26B-A4B-it-qat-IQ3_S-abliterated-524k");
  expect(p?.id).toBe("gemma4-26b");
  expect(profileForModel("unsloth/gemma4-26b-a4b-it-GGUF")?.id).toBe("gemma4-26b");
  // Sibling sizes stay unprofiled: a 12B must not inherit 26B sampling.
  expect(profileForModel("gemma-4-12b-it")).toBeNull();
  const config = baseConfig();
  expect(applyProfile(config, p)).toBe(true);
  expect(config.temperature).toBe(1.0);
  expect(config.topP).toBe(0.95);
  expect(config.maxReasoningChars).toBe(0);
  expect(config.compactTriggerTokens).toBe(200_000);
  // applyProfile never reverts knobs the incoming profile does not own: the
  // card top_p survives the switch back to the served Qwen.
  expect(applyProfile(config, profileById("qwen38-next"))).toBe(true);
  expect(config.compactTriggerTokens).toBe(400_000);
  expect(config.topP).toBe(0.95);
});

test("the mistral5-nemochonk profile matches NemoChonk ids and arms the parser", () => {
  const p = profileForModel("nemochonk-ultra-uncensored");
  expect(p?.id).toBe("mistral5-nemochonk");
  expect(profileForModel("nemochonk-ultra")?.id).toBe("mistral5-nemochonk");
  // The parser is family-scoped: NemoChonk gets the Mistral 5 scraper and
  // explicitly NOT the DS4-only DSML machinery.
  expect(dsmlWireEnabled("nemochonk-ultra-uncensored")).toBe(false);
  expect(toolParserFor("nemochonk-ultra-uncensored")).toBe("mistral5");
  expect(toolParserFor(MAYA)).toBeNull();
  expect(toolParserFor("some-random-llama")).toBeNull();
  const config = baseConfig();
  expect(applyProfile(config, p)).toBe(true);
  expect(config.maxReasoningChars).toBe(0);
  expect(config.compactTriggerTokens).toBe(400_000);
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

test("DSML wire scraping follows the profile: DS4 on, everything else off", () => {
  expect(dsmlWireEnabled(MAYA)).toBe(true);
  expect(dsmlWireEnabled(GSQ)).toBe(true);
  // Profiled engines that translate tool calls natively opt the machinery out.
  expect(dsmlWireEnabled("Qwen3.8-Flash-Next-IQ3_S")).toBe(false);
  expect(dsmlWireEnabled("gemma-4-26b-a4b-it")).toBe(false);
  // The Mistral 5 family has its own parser (src/mistral.ts): the DS4-only
  // DSML machinery must never touch its stream.
  expect(dsmlWireEnabled("nemochonk-ultra-uncensored")).toBe(false);
  // Unknown names are left untouched: DSML is a DeepSeek-dialect failure
  // mode, so scraping is opt-in through a profile, never a default.
  expect(dsmlWireEnabled("mixtral-8x7b-instruct")).toBe(false);
});
