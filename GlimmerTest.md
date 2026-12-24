# GlimmerTest — live cucode ⇄ Glimmer verification

Run this file top-to-bottom when a Glimmer serve is **already loaded** (never
start a model from inside this script — RAM rule: ask first). It closes what
static tests cannot: the serve actually serving a thinking channel, cucode
replaying it byte-identically, the KV checkpoint actually hitting, and
`ask_user` behaving with a real model behind the tool call.

Replace `PORT` below with the Glimmer serve's port (default 8080).

```
PORT=8080
```

Pass criteria are per-stage; record every stage's numbers in the Results
table at the bottom. A stage that cannot pass on this machine (vision off,
serve-side tool injection) is annotated, not skipped silently.

---

## Stage 0 — health probe (cheap, ~2 s)

```bash
curl -s http://127.0.0.1:$PORT/v1/models
```

Expect: JSON listing at least one model. Record the model id — every later
request must use exactly it. Non-JSON or connection refused → STOP, the
serve is not up; do not proceed and do not start anything.

## Stage 1 — wire probe (the core: dialect + replay + checkpoint)

Write `tmp/glimmer-wire-probe.ts` with the content below and run
`bun tmp/glimmer-wire-probe.ts PORT`. It does three requests:

1. **R1** asks for a short thinking answer and records which field the serve
   puts thinking in (`reasoning_content` | `reasoning` | `thinking` | none).
2. **R2** replays R1's assistant reply **with** the thinking field and asks
   a follow-up — measures time-to-first-token (TTFT).
3. **R3** is R2 with one extra character appended to the replayed content —
   a deliberate cache-bust — and measures TTFT again.

```ts
// tmp/glimmer-wire-probe.ts — usage: bun tmp/glimmer-wire-probe.ts 8080
const PORT = process.argv[2] ?? "8080";
const BASE = `http://127.0.0.1:${PORT}/v1/chat/completions`;
const MODEL = process.env.PROBE_MODEL ?? "glimmer";

type Msg = { role: string; content: string; [k: string]: unknown };

async function streamOnce(messages: Msg[]) {
  const t0 = performance.now();
  const res = await fetch(BASE, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, messages, stream: true, max_tokens: 160 }),
  });
  if (!res.ok || !res.body) return { status: res.status, body: await res.text(), ttft: -1, text: "", think: "", field: "" };
  let ttft = -1, text = "", think = "", field = "";
  const dec = new TextDecoder();
  for await (const chunk of res.body) {
    for (const line of dec.decode(chunk, { stream: true }).split("\n")) {
      if (!line.startsWith("data: ")) continue;
      const payload = line.slice(6).trim();
      if (payload === "[DONE]") continue;
      const delta = JSON.parse(payload)?.choices?.[0]?.delta;
      if (!delta) continue;
      if (typeof delta.content === "string" && delta.content) {
        if (ttft < 0) ttft = performance.now() - t0;
        text += delta.content;
      }
      for (const f of ["reasoning_content", "reasoning", "thinking"]) {
        if (typeof delta[f] === "string" && delta[f]) { if (ttft < 0) ttft = performance.now() - t0; think += delta[f]; field = f; }
      }
    }
  }
  return { status: res.status, body: "", ttft, text, think, field };
}

const ask: Msg[] = [
  { role: "system", content: "Be terse." },
  { role: "user", content: "Think about your answer, then reply with exactly the word READY." },
];

const r1 = await streamOnce(ask);
console.log(`R1 status=${r1.status} think_field=${r1.field || "NONE"} think_chars=${r1.think.length} answer=${JSON.stringify(r1.text.trim())}`);

const replay: Msg[] = [...ask];
const assistant: Msg = { role: "assistant", content: r1.text };
if (r1.think) assistant[r1.field] = r1.think; // replay thinking under the SAME spelling the serve used
replay.push(assistant, { role: "user", content: "Which single word did you just reply?" });
const r2 = await streamOnce(replay);
console.log(`R2 status=${r2.status} ttft=${r2.ttft.toFixed(0)}ms answer=${JSON.stringify(r2.text.trim())}`);

const bust: Msg[] = [...ask];
bust.push({ role: "assistant", content: r1.text + "!", ...(r1.think ? { [r1.field]: r1.think } : {}) },
  { role: "user", content: "Which single word did you just reply?" });
const r3 = await streamOnce(bust);
console.log(`R3 status=${r3.status} ttft=${r3.ttft.toFixed(0)}ms answer=${JSON.stringify(r3.text.trim())}`);

const ratio = r2.ttft > 0 && r3.ttft > 0 ? r3.ttft / r2.ttft : 0;
console.log(`VERDICT dialect=${r1.field || "none-served"} replay_accepted=${r2.status === 200} cache_ratio=${ratio.toFixed(2)} (R3/R2 TTFT; >1.5 means the byte-exact replay hit the checkpoint)`);
```

**Stage 1 pass criteria**

| Check | Pass when |
| --- | --- |
| dialect | `think_field` is one of the three spellings (NONE = this Glimmer build serves no thinking — record it, stages 2-3 still run) |
| replay accepted | `R2 status=200` — the serve accepts thinking replayed under its own spelling |
| checkpoint hit | `cache_ratio` clearly > 1 (R3 pays re-read, R2 doesn't). ~1.0 with both TTFTs small = cache can't be distinguished at this prompt size — rerun with `max_tokens: 400` and a longer R1 question before calling it a miss |
| coherence | R2's answer names READY — the model actually reads its own replayed thinking/content |

## Stage 2 — ask_user popup with a real model

Start a session against the serve (user runs this, or approve first):

```bash
CUCODE_PROVIDER_URL=http://127.0.0.1:$PORT/v1 CUCODE_MODEL=<model-id> bun src/main.ts
```

Prompt: `Call the ask_user tool right now with question "Pick a fruit" and options "Apple", "Kiwi". Do not ask in prose.`

- Popup `┌─ ask ─┐` renders with `▸ 1. Apple`; press ↓, Enter.
- The model's follow-up text acknowledges **Kiwi** (the tool result reached it).
- Repeat with Esc on the second call: the model must say it was dismissed,
  not re-ask identically.

Known noise: this serve's loop-guard injects notes mentioning
`ask_user_question` — that is the **serve's** tool name, not cucode's. A
model call to `ask_user_question` is serve injection bleed, recorded as a
note, not a cucode failure; `ask_user` itself is what must work.

## Stage 3 — provider-agnostic tool soak (5 min)

In the same session run, in order:

1. `glob for all *.ts under src` — expect file list, no tool errors.
2. `grep for "reasoning_content" in src` — expect matches with line numbers.
3. `read_file tests/ask-user-smoke.ts limit 20` — expect numbered lines.
4. `shell echo hello && pwd` — expect output (bash) or its refusal notice.
5. Ask it to `write tmp/glimmer-soak.txt with the word ok, then edit it to ok-edited, then read it back` — expect write→edit→read chain.

**Pass = zero `Tool error:` entries and no malformed-call retries in the
transcript.** Any `Tool error` line gets copied verbatim into Results.

## Stage 4 — ladder non-firing check (passive)

Throughout stages 2-3, no degrade notice ("dropped the thinking field",
"dropped sampling", "dropped tools") may appear — Glimmer accepts full
payloads. If one appears, copy the notice text verbatim; it names the
provider phrasing the widened `isPayloadRejection` still missed.

## Stage 5 — multi-turn checkpoint probe (why a real thread re-reads)

Stage 1 is one turn long, ~400 tokens, and carries no re-rendered tool call —
small enough to sit inside Glimmer's 3072-token SWA ring, so it hits even when
an agent thread misses everything. Stage 5 replays an **agent turn** (assistant
tool call → tool result → next user message) and isolates *which* replayed byte
leaves the checkpoint. It needs no cucode session: it talks to the serve
directly, exactly the way cucode does.

Write `tmp/glimmer-turn-probe.ts` and run `bun tmp/glimmer-turn-probe.ts PORT`.

```ts
// tmp/glimmer-turn-probe.ts — usage: bun tmp/glimmer-turn-probe.ts 8080
const PORT = process.argv[2] ?? "8080";
const BASE = `http://127.0.0.1:${PORT}/v1/chat/completions`;
const MODEL = process.env.PROBE_MODEL ?? "glimmer";

const TOOLS = [{
  type: "function",
  function: {
    name: "read_file", description: "Read a file.",
    parameters: { type: "object", properties: {
      path: { type: "string" },
      crop: { type: "object", properties: { x: { type: "number" }, y: { type: "number" },
        w: { type: "number" }, h: { type: "number" } }, required: ["x", "y", "w", "h"] },
    }, required: ["path"] },
  },
}];
// Padding pushes the prompt past the SWA ring, so a miss costs seconds, not
// milliseconds, and shows up in cached_tokens rather than in noise.
const PAD = "Strata probe padding line. ".repeat(320);
const SYS = { role: "system", content: `${PAD}\nCall read_file exactly once for /etc/hosts with crop x=1 y=2 w=3 h=4, then stop.` };

type Msg = Record<string, unknown>;
type Reply = { prompt: number; cached: number; ttft: number; content: string; think: string; calls: any[] };

async function ask(messages: Msg[], tools: unknown[], tag: string): Promise<Reply> {
  const res = await fetch(BASE, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, messages, tools, stream: true, max_tokens: 220,
      stream_options: { include_usage: true } }),
  });
  if (!res.ok || !res.body) throw new Error(`${tag}: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
  const t0 = performance.now();
  let ttft = -1, content = "", think = "", usage: any = {};
  const calls: Record<number, any> = {};
  const dec = new TextDecoder();
  for await (const chunk of res.body) {
    for (const line of dec.decode(chunk, { stream: true }).split("\n")) {
      if (!line.startsWith("data: ")) continue;
      const p = line.slice(6).trim();
      if (!p || p === "[DONE]") continue;
      const j = JSON.parse(p);
      if (j.usage) usage = j.usage;
      const d = j?.choices?.[0]?.delta;
      if (!d) continue;
      if (typeof d.content === "string" && d.content) { if (ttft < 0) ttft = performance.now() - t0; content += d.content; }
      if (typeof d.reasoning_content === "string" && d.reasoning_content) { if (ttft < 0) ttft = performance.now() - t0; think += d.reasoning_content; }
      for (const tc of d.tool_calls ?? []) {
        const i = tc.index ?? 0;
        const c = (calls[i] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
        if (tc.id) c.id = tc.id;
        if (tc.function?.name) c.function.name += tc.function.name;
        if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
      }
    }
  }
  return { prompt: usage.prompt_tokens ?? -1, cached: usage.prompt_tokens_details?.cached_tokens ?? -1,
    ttft, content, think, calls: Object.keys(calls).sort().map((k) => calls[k]) };
}

const row = (tag: string, r: Reply, base: number) =>
  console.log(`${tag.padEnd(10)} prompt=${String(r.prompt).padStart(6)} cached=${String(r.cached).padStart(6)} ` +
    `share=${((r.cached / (r.prompt || 1)) * 100).toFixed(1).padStart(5)}% ttft=${r.ttft.toFixed(0).padStart(5)}ms ` +
    (base > 0 ? `vs-T2=${(((r.cached - base) / base) * 100).toFixed(1)}%` : ""));

const u1 = { role: "user", content: "turn 1" };
const T1 = await ask([SYS, u1], TOOLS, "T1");
row("T1 cold", T1, 0);
if (!T1.calls.length) console.log("  NOTE: the reply carried no tool call — T3/T4 lose their meaning; re-run or raise max_tokens.");

// The replay cucode sends: the reply exactly as the serve wrote it.
const asWritten: Msg = { role: "assistant", content: T1.content,
  ...(T1.think ? { reasoning_content: T1.think } : {}), ...(T1.calls.length ? { tool_calls: T1.calls } : {}) };
const result: Msg = { role: "tool", tool_call_id: T1.calls[0]?.id ?? "call_0", content: "127.0.0.1 localhost" };
const next: Msg = { role: "user", content: "turn 2 — same question, answer in one word." };

const T2 = await ask([SYS, u1, asWritten, result, next], TOOLS, "T2");
row("T2 verbatim", T2, 0);
// T3: arguments re-spelled the way the ATEM template re-renders them (compact
// JSON, lowercase booleans) — what a client that round-trips JSON sends back.
const respell: Msg = { ...asWritten, tool_calls: T1.calls.map((c) => ({ ...c,
  function: { ...c.function, arguments: JSON.stringify(JSON.parse(c.function.arguments || "{}")) } })) };
const T3 = await ask([SYS, u1, respell, result, next], TOOLS, "T3");
row("T3 respell", T3, T2.cached);
// T4: history turn replayed without its thinking channel.
const noThink: Msg = { ...asWritten }; delete (noThink as any).reasoning_content;
const T4 = await ask([SYS, u1, noThink, result, next], TOOLS, "T4");
row("T4 nothink", T4, T2.cached);
// T5: tools array order moved (Muse renders the tool list inside the system block).
const T5 = await ask([SYS, u1, asWritten, result, next], [...TOOLS].reverse(), "T5");
row("T5 tools-reordered", T5, T2.cached);
```

Then read the engine log for hard resets:

```bash
grep -c "KV cache invalidated by previous cancellation" \
  /c/Apps/strata/terminal/strata-glimmer-uncensored-iq3_s-512k.log
```

**Read the rows this way.** T2 is the pass line: `cached` should be close to
T1's `prompt + generated` — the checkpoint held. Every later row that falls
well below T2 names a replay byte that leaves the conversation cache at that
turn, and because Glimmer's KV is hybrid (`swa_ring=3072`, `paged_pages=0`) it
cannot rewind to an earlier mark: it re-reads from that turn to the end, which
is what "the whole prompt is reread" feels like.

- **T3 ≪ T2** → the serve re-renders ATEM calls from *parsed* values (its
  WrittenCalls replay is probed for the XML `<parameter=k>` spelling and so
  never arms for Muse). Fix: replay arguments in the template's own spelling,
  or let the probe accept ATEM templates.
- **T4 ≪ T2** → the thinking channel is part of the rendered history; dropping
  it on replay busts. cucode replays it, so this row is a regression guard.
- **T5 ≪ T2** → the tool array rides in the head. Keep it byte-stable: no
  late-joining MCP tools, no mid-session tool toggles, fixed thinking level
  (`Reasoning strength: N` is in the system block too).
- **Any hit on the log grep** → a cancelled read hard-reset the slot to pos 0;
  that is an abort (ESC, a dropped stream, serve preemption), not a re-render.

Do not press ESC while any of these streams runs, and do not let a probe
request finish by length mid-tool-call: a half-written call makes T2 itself
meaningless. If the serve answers 400 for `tools`, record the body verbatim —
the pack template demands `arguments` as a mapping, not a string.

---

## Results

| Stage | Result | Numbers / verbatim evidence |
| --- | --- | --- |
| 0 health | ☑ pass ☐ fail | model id: `glimmer-gsq-rco-iq3_s-uncensored` (status loaded, ctx 524288) |
| 1 dialect | ☑ pass ☐ n/a | field: `reasoning_content` (R1 think_chars=686, answer `READY`, max_tokens 400 rerun) |
| 1 replay | ☑ pass ☐ fail | R2 status: 200, answer `READY` (coherence ✓) |
| 1 checkpoint | ☑ pass ☐ inconclusive | Tail-bust: R2/R3 TTFT 78/76ms, ratio 0.98, both `cached_tokens=370` vs R1 0. Head-bust: R2 75ms cached 370 → R3 1080ms cached 30, ratio 14.33 |
| 2 ask_user pick | ☑ pass ☐ fail | Popup `▸ 1. Apple` → ↓ → `▸ 2. Kiwi`; tool result `User answered: Kiwi`; follow-up `Kiwi it is.` |
| 2 ask_user dismiss | ☑ pass ☐ fail | Esc → tool result `[ask_user: the person dismissed the question (Esc) and declined to choose. Do not re-ask the same…]` |
| 3 soak | ☑ pass ☐ fail | tool errors: none. glob: 42 `*.ts` under src; grep: `api.ts:170`/`api.ts:171` matches; read_file: lines 1–20 of tests/ask-user-smoke.ts; shell: `exit 0 / hello / C:/Apps/cucode`; write→edit→read: file content `ok-edited` |
| 4 ladder quiet | ☑ pass ☐ fail | notices: none; `ask_user_question` bleed: false |
| 5 checkpoint holds | ☐ pass ☐ fail ☐ not run | T1 prompt/cached: ; T2 verbatim cached ≥ 0.85 × (T1 prompt+reply)? ; T3 respell Δ: ; T4 nothink Δ: ; T5 tools-reordered Δ: ; `KV cache invalidated by previous cancellation` hits: |

Overall: the session's replay/ladder/dialect work is **verified live** only
when stages 1 (all rows) and 2 both pass; stages 3-4 are regression guards.
