import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compactTriggerTokensFor, loadConfig, type Config } from "../src/config";
import { allProfiles, applyProfile, dsmlDialectFor, dsmlWireEnabled, listProfiles, profileById, profileForModel, profileProblems, profileRoots, profileSourceLabel, reasoningFieldFor, reconcileProfile, reloadProfiles, syncReasoningReplay, toolParserFor } from "../src/modelProfiles";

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

test("the qwen38-next card documents every thinking level and tags the extended ones", () => {
  const p = profileById("qwen38-next");
  const levels = p?.thinkingLevels ?? {};
  // The DavidAU template's full ladder: 41 modes, every one explained.
  expect(Object.keys(levels).length).toBe(41);
  for (const name of ["low", "medium", "xhigh", "ultra", "off", "coder", "holodeck", "xspoon"]) {
    expect(levels[name]?.length).toBeGreaterThan(0);
  }
  // The template's own effort ladder stays untagged; the bolted-on personas
  // (and their x-variants) are the extensions the picker marks "extended".
  const extended = p?.extendedThinkingLevels ?? [];
  expect(extended.length).toBe(38);
  expect(extended).not.toContain("low");
  expect(extended).not.toContain("medium");
  expect(extended).not.toContain("xhigh");
  expect(extended).toContain("ultra");
  expect(extended).toContain("coder");
  expect(extended).toContain("xspoon");
  // Names load lowercase, the same shape the engine reports levels in.
  expect(Object.keys(levels).every((name) => name === name.toLowerCase())).toBe(true);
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

test("NemoChonk keeps its behavior in cucode logic without a prompt addendum", () => {
  const model = "nemochonk-ultra-uncensored";
  const p = profileForModel(model);
  expect(p?.id).toBe("mistral5-nemochonk");
  expect(p?.addendum).toBe("");
  expect(toolParserFor(model)).toBe("mistral5");
  expect(dsmlWireEnabled(model)).toBe(false);

  const config = baseConfig();
  expect(applyProfile(config, p)).toBe(true);
  expect(config.maxReasoningChars).toBe(0);
  expect(config.compactTriggerTokens).toBe(400_000);
});

// ---------------------------------------------------------------- profiles as files

test("every shipped profile is a JSON file that loads clean", () => {
  const shipped = profileRoots()[0];
  const loaded = allProfiles();
  const ids = loaded.map((p) => p.id);
  expect(new Set(ids).size).toBe(ids.length);
  // Deterministic listing: alphabetical by file name inside the shipped root.
  expect(ids).toEqual([...ids].sort());
  expect(profileProblems()).toEqual([]);
  for (const p of loaded) {
    expect(p.source?.startsWith(shipped)).toBe(true);
    expect(p.label.length).toBeGreaterThan(0);
    expect(p.patterns.length).toBeGreaterThan(0);
    // NemoChonk is logic-only: its parser and knobs live in cucode, not in
    // prompt guidance. Other shipped profiles still carry an addendum.
    if (p.id === "mistral5-nemochonk") expect(p.addendum).toBe("");
    else expect(p.addendum.length).toBeGreaterThan(0);
    for (const [key, value] of Object.entries(p.set)) {
      expect(typeof value === "number" || typeof value === "boolean").toBe(true);
      expect(key).not.toBe("");
    }
  }
});

test("the glimmer-muse profile binds the served Glimmer id", () => {
  const GLIMMER = "glimmer-gsq-rco-iq3_s-uncensored";
  const p = profileForModel(GLIMMER);
  expect(p?.id).toBe("glimmer-muse");
  // Native function calling on the Strata serve: no wire scraping, and the
  // thinking channel is the llama.cpp/Strata spelling.
  expect(dsmlWireEnabled(GLIMMER)).toBe(false);
  expect(toolParserFor(GLIMMER)).toBeNull();
  expect(reasoningFieldFor(GLIMMER)).toBe("reasoning_content");
  const config = baseConfig();
  expect(applyProfile(config, p)).toBe(true);
  expect(config.maxReasoningChars).toBe(0);
  expect(config.compactTriggerTokens).toBe(49_152);
  // The pin is a latency bound, not a window fit: it has to sit well inside
  // the 524k window the serve booted, and it outranks the percent rule.
  expect(compactTriggerTokensFor({ ...config, maxContext: 524_288, contextReserve: 2_048 })).toBe(49_152);
  // A DeepSeek id that also carries the "gsq-rco" family tag must not be
  // stolen by the Glimmer file: the longest matching pattern wins.
  expect(profileForModel(GSQ)?.id).toBe("ds4-1214");
});

test("a machine-root file replaces the shipped profile of the same id", () => {
  const dir = mkdtempSync(join(tmpdir(), "cucode-profiles-"));
  // CUCODE_HOME points at a home, so the root is <home>/.cucode/profiles.
  const root = join(dir, ".cucode", "profiles");
  mkdirSync(root, { recursive: true });
  const home = process.env.CUCODE_HOME;
  try {
    writeFileSync(
      join(root, "qwen38-next.json"),
      JSON.stringify({
        id: "qwen38-next",
        label: "my tuned Qwen box",
        patterns: ["qwen3.8-flash-next"],
        set: { compactTriggerTokens: 120_000, reasoningInContext: false, temperature: "0.6" },
      }),
    );
    process.env.CUCODE_HOME = dir;
    const loaded = reloadProfiles();
    const p = profileById("qwen38-next", loaded);
    expect(p?.label).toBe("my tuned Qwen box");
    expect(p?.set.compactTriggerTokens).toBe(120_000);
    expect(p?.set.reasoningInContext).toBe(false);
    // A string where a number belongs is dropped and named, never coerced
    // into the request body.
    expect(p?.set.temperature).toBeUndefined();
    expect(profileProblems().some((x) => x.message.includes('"temperature"'))).toBe(true);
    expect(profileSourceLabel(p!)).toBe("~/.cucode/profiles/qwen38-next.json");
    const config = baseConfig();
    expect(applyProfile(config, p!)).toBe(true);
    expect(config.reasoningInContext).toBe(false);
    expect(config.temperature).toBe(baseConfig().temperature);
    // The shipped file is gone from the listing, not stacked beside it.
    expect(loaded.filter((x) => x.id === "qwen38-next")).toHaveLength(1);
    expect(listProfiles("qwen38-next").some((r) => r.startsWith("* qwen38-next - my tuned Qwen box"))).toBe(true);
  } finally {
    if (home === undefined) delete process.env.CUCODE_HOME;
    else process.env.CUCODE_HOME = home;
    reloadProfiles();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a broken profile file is skipped and named, never a failed start", () => {
  const dir = mkdtempSync(join(tmpdir(), "cucode-profiles-"));
  const root = join(dir, ".cucode", "profiles");
  mkdirSync(root, { recursive: true });
  const home = process.env.CUCODE_HOME;
  try {
    writeFileSync(join(root, "broken.json"), "{ not json ");
    writeFileSync(join(root, "nokeys.json"), JSON.stringify({ id: "nokeys", label: "no patterns" }));
    writeFileSync(join(root, "wrongname-muse.json"), JSON.stringify({ id: "glimmer-muse", label: "workspace glimmer", patterns: ["glimmer"] }));
    process.env.CUCODE_HOME = dir;
    const loaded = reloadProfiles();
    const problems = profileProblems();
    expect(loaded.some((p) => p.id === "nokeys")).toBe(false);
    expect(loaded.some((p) => p.id === "broken")).toBe(false);
    expect(problems.some((x) => x.file.endsWith("broken.json"))).toBe(true);
    expect(problems.some((x) => x.message.includes("at least one model-id substring"))).toBe(true);
    expect(problems.some((x) => x.message.includes("file name does not match"))).toBe(true);
    // The override still lands: the id, not the file name, is the key.
    expect(profileById("glimmer-muse", loaded)?.label).toBe("workspace glimmer");
    // And the profiles that did load are usable by the rest of the app.
    expect(profileForModel("qwen3.8-flash-next-iq3_s-abliterated-524k")?.id).toBe("qwen38-next");
  } finally {
    if (home === undefined) delete process.env.CUCODE_HOME;
    else process.env.CUCODE_HOME = home;
    reloadProfiles();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("reasoning replay follows the connected model: DS4 off, everything else on", () => {
  const config = baseConfig();
  // The DS4 family is the one whose profiles pay for replay, so it is the only
  // one that turns it off.
  config.reasoningInContext = true;
  applyProfile(config, profileForModel(MAYA));
  expect(config.reasoningInContext).toBe(false);
  // Moving on to another family restores it. A stale false was silent and
  // expensive: every later turn re-read the whole previous thinking reply.
  expect(applyProfile(config, profileById("qwen38-next"))).toBe(true);
  expect(config.reasoningInContext).toBe(true);
  // A profile that states the knob in `set` owns that answer either way.
  const qwen = profileById("qwen38-next")!;
  applyProfile(config, { ...qwen, set: { ...qwen.set, reasoningInContext: false } });
  expect(config.reasoningInContext).toBe(false);
});

test("syncReasoningReplay heals a stale value with no profile switch", () => {
  const config = baseConfig();
  // The state a real config reached: a DS4 session set the knob, the model
  // moved, and the profile id was already recorded, so nothing re-applied it.
  config.model = "qwen3.8-flash-next-iq3_s-abliterated-524k";
  config.modelProfileId = "qwen38-next";
  config.reasoningInContext = false;
  expect(syncReasoningReplay(config)).toBe(true);
  expect(config.reasoningInContext).toBe(true);
  expect(syncReasoningReplay(config)).toBe(false);
  // A DS4 model connected: the false is the right answer and the heal agrees.
  config.model = MAYA;
  config.modelProfileId = "ds4-1214";
  config.reasoningInContext = true;
  expect(syncReasoningReplay(config)).toBe(true);
  expect(config.reasoningInContext).toBe(false);
  // No profile at all and a model nobody claims: replay stays on.
  config.model = "some-unknown-thinking-model";
  config.modelProfileId = "";
  config.reasoningInContext = false;
  expect(syncReasoningReplay(config)).toBe(true);
  expect(config.reasoningInContext).toBe(true);
});
