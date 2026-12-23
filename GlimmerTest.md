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

---

## Results

| Stage | Result | Numbers / verbatim evidence |
| --- | --- | --- |
| 0 health | ☐ pass ☐ fail | model id: |
| 1 dialect | ☐ pass ☐ n/a | field: |
| 1 replay | ☐ pass ☐ fail | R2 status: |
| 1 checkpoint | ☐ pass ☐ inconclusive | R2/R3 TTFT ms: / ratio: |
| 2 ask_user pick | ☐ pass ☐ fail | |
| 2 ask_user dismiss | ☐ pass ☐ fail | |
| 3 soak | ☐ pass ☐ fail | tool errors: |
| 4 ladder quiet | ☐ pass ☐ fail | notices: |

Overall: the session's replay/ladder/dialect work is **verified live** only
when stages 1 (all rows) and 2 both pass; stages 3-4 are regression guards.
