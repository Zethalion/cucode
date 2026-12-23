import type { Config } from "./config";

/**
 * Model profiles: named bundles of knobs and system-prompt guidance that a
 * model family needs to work well on local engines, distilled from measured
 * debug.log evidence rather than guesses. A profile applies when a matching
 * model id is adopted, at startup while no profile decision has been
 * recorded (reconcileProfile), or via /profile; it never rewrites values
 * behind the user's back afterwards - later knob edits belong to the user.
 */
export type ProfileKnob =
  | "maxReasoningChars"
  | "reasoningContextChars"
  | "temperature"
  | "topP"
  | "topK"
  | "minP"
  | "repeatPenalty"
  | "compactTriggerTokens"
  | "compactKeepTokens";

export interface ModelProfile {
  id: string;
  label: string;
  /** Case-insensitive substrings matched against model ids. */
  patterns: string[];
  /** Knobs written when the profile applies (each value evidence-backed). */
  set: Partial<Pick<Config, ProfileKnob>>;
  /** Appended to the system prompt for every turn while the profile is active. */
  addendum: string;
  /**
   * Whether the served engine lets DeepSeek-style DSML tool-call markup leak
   * into content/reasoning text (false when the chat template translates
   * tool calls natively into provider tool_calls). Absent = false: wire
   * scraping is OPT-IN per profile - the DSML dialect is a DeepSeek-family
   * failure mode, and scraping a native engine's own tool-call spellings
   * risks eating real output (measured: swallowed whole stream tails).
   * Gates src/dsml.ts only.
   */
  dsml?: boolean;
  /**
   * DSML/channel dialect for the checkpoint: "1017" is the original
   * DSML-bar invoke dialect; "1214" adds plain <DSML>/<invoke>/to=functions.*
   * spellings and [analysis]/<think> channel markers. Defaults to "1017"
   * when dsml is true.
   */
  dsmlDialect?: "1017" | "1214";
  /**
   * Text-channel tool-call dialect for engines whose serve writes calls
   * into prose instead of provider tool_calls. "mistral5" is the
   * [TOOL_CALLS]name[ARGS]{json} spelling the Mistral 5 family (NemoChonk)
   * leaks on the Strata serve; it is parsed by src/mistral.ts, never by
   * the DS4-only DSML machinery. Absent = no text-channel scraping.
   */
  toolParser?: "mistral5";
  /**
   * The message field this provider family uses for the thinking channel,
   * in both directions: served on streamed deltas and accepted on replay.
   * llama.cpp and Strata spell it `reasoning_content`, OpenRouter-style
   * relays `reasoning`, a few others `thinking`. Absent = auto-detect from
   * what the provider actually serves (remembered per config) and default
   * to `reasoning_content`. Internally the channel is always
   * ChatMessage.reasoning_content; this knob only names the wire dialect.
   */
  reasoningField?: "reasoning_content" | "reasoning" | "thinking";
}

export const BUILTIN_PROFILES: ModelProfile[] = [
  {
    id: "ds4-1214",
    label: "DeepSeek V4.1 Flash 1214, local Maya/GSQ engines (disk-streamed MoE)",
    patterns: [
      "deepseek-v4.1-flash-1214",
      "deepseek-v4.1-flash-uncensored-1214",
      "deepseek-v4.1-flash-abliterated-1214",
      "deepseek-v4.1-flash-uncensored-gsq-rco",
    ],
    // Served with a raw template: DSML drafts land in the text channel and
    // must be scraped off the wire. The 1214 checkpoint also leaks plain
    // <DSML>/<invoke>/to=functions.* spellings and <think>/[analysis] markers.
    dsml: true,
    dsmlDialect: "1214",
    set: {
      // Measured: 1214-Maya reasons past 24,000 chars on ORDINARY turns; the
      // generic cap aborted every turn and double-capped for ~16 min per
      // action on engines whose template ignores thinking kwargs. Keep the
      // repetition sentinel, drop the length cap.
      maxReasoningChars: 0,
      // No absolute pin: compaction follows the configured
      // compactTriggerPercent rule, so the set percentage is the trigger.
      compactTriggerTokens: 0,
    },
    addendum:
      'Model profile "ds4-1214": this local DeepSeek V4.1 Flash 1214 engine streams at roughly 11 tokens/s and reasons verbosely on every turn. Work inside that: (1) multiple tool calls per turn are supported - batch independent calls when useful, but avoid redundant parallel calls; (2) build large files through successive small edit_file appends (~100 lines each) instead of one huge write_file response; (3) read targeted line ranges, never whole files; (4) compaction follows the configured percent trigger. Channel hygiene: the 1214 checkpoint can leak <think>/</think>, [analysis], and DSML fragments; keep visible prose free of channel markers and DSML tags, and use DSML only for tool calls.',
  },
  {
    id: "ds4-1017",
    label: "DeepSeek V4.1 Flash 1017, local Maya/GSQ engines",
    patterns: ["deepseek-v4.1-flash-1017", "deepseek-v4.1-flash"],
    // The original DSML dialect was calibrated for 1017; keep it separate from
    // 1214 so a checkpoint-specific parser/addendum does not bleed across.
    dsml: true,
    dsmlDialect: "1017",
    set: {
      maxReasoningChars: 0,
      compactTriggerTokens: 0,
    },
    addendum:
      'Model profile "ds4-1017": this local DeepSeek V4.1 Flash 1017 engine uses the 1017 DSML tool-call dialect (DSML invoke/parameter blocks). Work inside that: (1) prefer one tool call per turn when the engine is slow; (2) build large files through successive small edit_file appends (~100 lines each); (3) read targeted line ranges, never whole files; (4) as context nears the compaction limit, finish the current stage cleanly and state progress in a few lines.',
  },
  {
    id: "mistral5-nemochonk",
    label: "Mistral 5 family (NemoChonk Ultra), local Strata engine (524k window)",
    patterns: ["nemochonk"],
    // NemoChonk is the Mistral 5 family on the Strata serve. Its chat
    // template translates tool calls natively most of the time, but under
    // load it writes them into the visible text as
    // [TOOL_CALLS]name[ARGS]{"json": ...} blocks instead of provider
    // tool_calls (measured: session f0490756, nemochonk-ultra-uncensored,
    // 2026-12-22 - eight such turns, each ending in "tool call format
    // failed, retry"). src/mistral.ts scrapes that dialect from both
    // channels. This is NOT the DeepSeek DSML dialect: dsml stays false so
    // src/dsml.ts never touches this engine's stream.
    dsml: false,
    toolParser: "mistral5",
    set: {
      // Measured: NemoChonk reasons 250-5200 chars per turn on ordinary
      // work with no runaway loops; the generic 24k cap is dead weight and
      // only risks cutting a legitimate long plan. Keep the repetition
      // sentinel, drop the length cap.
      maxReasoningChars: 0,
      // The Strata serve boots the Ultra pack at --ctx 524288 (pinned
      // setup record). Compact near the ceiling of the window it actually
      // serves, with headroom, instead of inheriting a small engine's pin.
      compactTriggerTokens: 400_000,
    },
    addendum:
      'Model profile "mistral5-nemochonk": this local Mistral 5 family engine (NemoChonk Ultra, Strata serve) streams with native function calling and a 524k window. Measured on the 2026-12-22 serve: when the template falls back to text, it writes calls as [TOOL_CALLS]name[ARGS]{"arg": "value"} blocks in prose - cucode scrapes those into real tool calls, but the cleanest path is to let the engine emit native tool_calls: end every turn with a real tool call or a finished answer, never a bare plan. Work to its strengths: (1) batch independent tool calls in one turn; (2) a single write_file up to ~15k characters is safe; use edit_file for follow-ups; (3) reasoning runs 250-5000 chars per turn and is healthy - keep it single-pass and decision-oriented; (4) context stays usable until it nears ~400k prompt tokens, where you close the current stage cleanly and state progress in a few lines. Never type literal channel markers ([reasoning], [TOOL_CALLS], [ARGS]) in visible prose: they are engine wiring, not style.',
  },
  {
    id: "qwen38-next",
    label: "Qwen3.8 Flash Next, local strata engine (IQ3_S abliterated, 524k window)",
    patterns: ["qwen3.8-flash-next"],
    // The engine translates tool calls natively; leaked text-channel drafts
    // use <tool_call|>-style closers the DeepSeek filter can never close,
    // so wire scraping is off (measured: it swallowed whole stream tails).
    // Measured 2026-12-18: a draft with a properly closed <tool_call> sat in
    // the monologue and rendered in the think box while the native call never
    // fired; finalizeStream now strips closed draft blocks from thought text
    // for wire-off engines, covering that without the filter's tail risk.
    dsml: false,
    set: {
      // Measured over 336 served responses: reasoning is usually 2-11k chars
      // but legitimately reaches 24-55k on big turns; the old 24,000 cap
      // aborted 13 streams at exactly ~24,000 and the repetition sentinel
      // never fired on its own. Keep the sentinel, drop the length cap.
      maxReasoningChars: 0,
      // Measured: tool-call grammar and ~55 tok/s hold steady from 50k past
      // 500k prompt tokens (zero dead-end turns above 150k). The inherited
      // 48k trigger shredded ten times more memory than this engine needs;
      // compact near the ceiling of the 524k window it actually serves.
      compactTriggerTokens: 400_000,
      // Sampling per the serving lineage: the quantization-release card
      // (ISTA-DASLab/Qwen3.8-Flash-Next-GSQ-RCO-GGUF - the served IQ3_S is
      // its abliterated derivative) carries no sampler section of its own;
      // the sampler lives on the Qwen/Qwen3.8-Flash-Next base card, which
      // recommends temperature 1.0, top_p 0.95, top_k 20, min_p 0 for
      // THINKING mode (its legacy Qwen3 value was 0.6; the 3.8 card moved
      // thinking to 1.0). topP stays card-exact at 0.95, and top_k 20 /
      // min_p 0 are pinned request-side by this profile (they used to be
      // reachable only through engine boot flags). temperature 0.6 is a deliberate
      // measured deviation, not a card value: on the 2026-12-17 serve the
      // card's 1.0 let thinking drift into filler paraphrase loops on
      // over-deliberated decisions - content turns ended mid-sentence into
      // fresh thinking blocks, two manual resumes - so this profile keeps
      // the older 0.6 that measurably dampened them.
      temperature: 0.6,
      topP: 0.95,
      topK: 20,
      minP: 0,
    },
    addendum:
      'Model profile "qwen38-next": this local Qwen3.8 Flash Next engine streams at roughly 55 tokens/s and keeps both tool-call grammar and speed intact up to ~400k prompt tokens (measured: zero malformed turns above 150k context). Work to those strengths: (1) batch independent tool calls in one turn - parallel calls are field-proven here; (2) a single write_file up to ~15k characters is safe; use edit_file for targeted follow-ups; (3) no one-call-per-turn discipline is needed - finish stages with momentum; (4) context stays usable until it nears ~400k prompt tokens: there, close the current stage cleanly and state progress in a few lines. Hygiene measured 2026-12-17 on this serve: never type literal channel markers ([reasoning] or the end-of-thinking token) in visible prose - if markers appear in the output, the serving template is not translating the thinking channel: that is an engine fault to report, not a style to imitate. End every turn with a real tool call (name plus arguments) or a finished answer - never with a bare plan or a trailing colon, or the turn ends empty and the session stalls. Keep thinking single-pass and decision-oriented: when a question starts paraphrasing itself, adopt the simplest safe reading and act on it.',
  },
  {
    id: "gemma4-26b",
    label: "Gemma 4 26B A4B, sampling and window straight from the google card",
    patterns: ["gemma-4-26b", "gemma4-26b"],
    // Native function calling per the card; reversed-end mark-up likewise
    // outside the DeepSeek dialect - no wire scraping.
    dsml: false,
    set: {
      // Straight off the publishing source: the google/gemma-4-26B-A4B-it
      // card (Best Practices) and its bundled generation_config.json agree
      // on ONE sampling configuration for every use case - temperature=1.0,
      // top_p=0.95, top_k=64. cucode can only send the first two; top_k is
      // engine-side and the addendum tells the model to ask for it.
      temperature: 1.0,
      topP: 0.95,
      // The card designs every Gemma 4 as a reasoner with a switchable
      // thinking channel, so long thinking is a feature, not a runaway:
      // keep the repetition sentinel, drop the character cap.
      maxReasoningChars: 0,
      // The card states a 256k window for this class; compact with
      // headroom. Quantized local engines often serve less - correct this
      // in the config menu to match the -c the engine actually booted.
      compactTriggerTokens: 200_000,
    },
    addendum:
      'Model profile "gemma4-26b": per the originating card (google/gemma-4-26B-A4B-it - the real active-expert size is A4B, not A3B) this is a thinking MoE with native function calling and a 256k window. Card sampling temperature=1.0 and top_p=0.95 are adopted by this profile; the third leg, top_k=64, is engine-side - if the server was not started with it, run llama.cpp with --top-k 64. The wire format from the Google card uses channel mark-up with the pipe at the WRONG end of the closer: thinking streams as <|channel>thought ... <channel|> and tool calls as <|tool_call>call:NAME {json}<tool_call|>. The cucode stream filter speaks the DeepSeek dialect and cannot close those reversed-end tags, so serve the latest Google chat template (early GGUF quants were fixed by re-download) and let the engine translate tool calls natively; raw channel tags leaking into visible output are a template fault, not model chatter. With thinking disabled the model still emits an empty thought block - that is normal. Never feed thoughts from earlier turns back into history; tool-call turns should keep their thinking. Put images before text in multimodal prompts.',
  },
];

export function profileForModel(
  model: string,
  profiles: ModelProfile[] = BUILTIN_PROFILES,
): ModelProfile | null {
  const m = (model || "").trim().toLowerCase();
  if (!m) return null;
  for (const p of profiles) {
    if (p.patterns.some((pattern) => m.includes(pattern.toLowerCase()))) return p;
  }
  return null;
}

/**
 * Whether the DSML wire machinery may touch this model's stream: only
 * engines whose profile opts in explicitly (ModelProfile.dsml === true -
 * the DeepSeek DS4 family) get scraping. Native-translation engines and
 * unknown names alike keep their streams untouched: the DeepSeek dialect
 * is not theirs, and scraping it off foreign output ate real stream tails
 * when measured. A new DeepSeek-dialect serve opts in with dsml: true.
 */
export function dsmlWireEnabled(model: string): boolean {
  return profileForModel(model)?.dsml === true;
}

/** Checkpoint-specific DSML/channel dialect; defaults to the original 1017 dialect. */
export function dsmlDialectFor(model: string): "1017" | "1214" {
  const profile = profileForModel(model);
  return profile?.dsmlDialect ?? "1017";
}

/**
 * Text-channel tool-call parser for the model's family, if any. Only
 * engines whose profile names one (toolParser) get prose scraping, and the
 * parser lives beside its family: "mistral5" is served by src/mistral.ts,
 * never by the DS4-only DSML machinery. Unknown names get null - no
 * scraping, streams stay verbatim.
 */
export function toolParserFor(model: string): "mistral5" | null {
  return profileForModel(model)?.toolParser ?? null;
}

/** The pinned thinking-channel wire field for this model, if its profile
 * states one; null means auto-detect (see api.ts REASONING_FIELDS). */
export function reasoningFieldFor(
  model: string,
): "reasoning_content" | "reasoning" | "thinking" | null {
  return profileForModel(model)?.reasoningField ?? null;
}

export function profileById(
  id: string,
  profiles: ModelProfile[] = BUILTIN_PROFILES,
): ModelProfile | null {
  const t = (id || "").trim().toLowerCase();
  if (!t || t === "none") return null;
  return profiles.find((p) => p.id === t) ?? null;
}

/**
 * Write the profile's knobs into config and stamp its id (null clears).
 * Returns true when anything changed, so callers save and announce once.
 * Clearing removes the id and its guidance but keeps the knob values: the
 * user may have tuned them since, and reversal must not clobber that.
 */
export function applyProfile(config: Config, profile: ModelProfile | null): boolean {
  let changed = config.modelProfileId !== (profile?.id ?? "");
  config.modelProfileId = profile?.id ?? "";
  if (!profile) return changed;
  for (const key of Object.keys(profile.set) as ProfileKnob[]) {
    const value = profile.set[key];
    if (value === undefined) continue;
    if (config[key] !== value) {
      changed = true;
      config[key] = value;
    }
  }
  return changed;
}

/**
 * Auto-bind policy for startup and detection: while NO profile decision has
 * been recorded (modelProfileId empty - never adopted, never cleared), bind
 * the profile matching the configured model, so its card sampling and limits
 * are active from the first request. This closes a real gap: a config that
 * already carried a profile-bearing id (set by hand, or finalized before the
 * profile existed) never passed through the adopt path, so the profile sat
 * inert while the model string matched it perfectly. Any non-empty id is a
 * recorded decision and is never touched: an explicit profile stays chosen,
 * and "none" (the /profile opt-out) keeps auto-binding silent. Returns the
 * applied profile, or null, so the caller announces and saves exactly once.
 */
export function reconcileProfile(config: Config): ModelProfile | null {
  if ((config.modelProfileId || "").trim()) return null;
  const profile = profileForModel(config.model);
  if (!profile) return null;
  applyProfile(config, profile);
  return profile;
}

/** Lines for `/profile`: active marker, id, label, and the knobs it holds. */
export function listProfiles(
  activeId: string,
  profiles: ModelProfile[] = BUILTIN_PROFILES,
): string[] {
  return profiles.map(
    (p) =>
      `${p.id === (activeId || "") ? "*" : " "} ${p.id} - ${p.label} (knobs: ${
        Object.keys(p.set).join(", ") || "none"
      })`,
  );
}
