// Compaction must not silently delete a session's history.
//
// A compaction whose summarizer call fails used to fall back to
// "drop oldest turns until the ESTIMATE fits the trigger", while the trigger
// is compared against MEASURED engine tokens. On a big session that pair of
// mistakes erased 478 turns, wrote no note about it, saved the wreck as the
// session record, and the next `cucode --resume last` came back with three
// messages - the transcript log still had everything, the model had nothing.
//
// Phase A (summarizer refusing): the surviving window keeps its recent turns,
// carries a note naming what was lost, and the dead summarizer is asked about
// once per turn instead of once per step.
// Phase B: `/compact restore` puts that history back.
// Phase C (summarizer working): the normal handoff-notes path still runs, and
// a resume in a fresh folder still receives it.
export {};
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43911;
const MARKERS = ["ONE", "TWO", "THREE", "FOUR", "FIVE", "SIX", "SEVEN", "EIGHT"];

let summarizerDown = true;
let requestCount = 0;
let chatBodies: any[] = [];
let summaryReqs = 0;
/** Size of the transcript body the summarizer was actually sent. */
let summaryTranscriptChars: number[] = [];

function sse(content: string): Response {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(
        encoder.encode(
          `data: {"choices":[{"index":0,"delta":{"content":${JSON.stringify(content)}}}]}\n\n`,
        ),
      );
      c.enqueue(
        encoder.encode(
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}\n\n',
        ),
      );
      c.enqueue(encoder.encode("data: [DONE]\n\n"));
      c.close();
    },
  });
  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    const text = JSON.stringify(body);
    if (text.includes("title coding-agent sessions")) return sse("mock title");
    if (text.includes("Conversation to compact") || text.includes("You are compacting")) {
      summaryReqs += 1;
      const ask = String(body.messages[1]?.content ?? "");
      const at = ask.indexOf("Conversation to compact:");
      summaryTranscriptChars.push(at >= 0 ? ask.length - at : ask.length);
      if (process.env.SHOW_OUT) console.log(`SUMMARY-REQ ${summaryReqs} transcript=${summaryTranscriptChars.at(-1)} chars down=${summarizerDown}`);
      if (!summarizerDown) return sse("HANDOFF SUMMARY: the earlier turns happened.");
      // 400 (not 500): a transcript over the window is a refusal the client
      // must not sit and retry, which is exactly how the field failure read.
      return new Response(
        JSON.stringify({
          error: { message: "this model's maximum context length is 4096 tokens" },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      );
    }
    requestCount += 1;
    // Capacity probes are one-message requests; keep them out of the wire
    // capture so a probe arriving after a chat request cannot masquerade as it.
    if ((body.messages ?? []).length > 1) chatBodies.push(body);
    if (process.env.SHOW_OUT) {
      console.log(
        `REQ ${requestCount} ` +
          body.messages
            .map((m: any) => `${m.role}:${String(m.content ?? "").replace(/\s+/g, " ").slice(0, 22)}`)
            .join(" | "),
      );
    }
    return sse(`reply-${requestCount}`);
  },
});

const main = join(process.cwd(), "src", "main.ts");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stripAnsi = (s: string) =>
  s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;? ]*[A-Za-z]/g, "");

const results: string[] = [];
const check = (name: string, pass: boolean, extra = "") => {
  results.push(`${pass ? "OK  " : "FAIL"} ${name}${extra ? ` ${extra}` : ""}`);
  if (!pass) process.exitCode = 1;
};

const promptFor = (marker: string, chars = 30) =>
  `say MARKER-${marker} ${"filler text for the transcript ".repeat(chars)}`;

interface Homes {
  home: string;
  wsA: string;
  wsB: string;
}

function freshHomes(label: string): Homes {
  return {
    home: mkdtempSync(join(tmpdir(), `cucode-compact-${label}-`)),
    wsA: mkdtempSync(join(tmpdir(), `cucode-compact-${label}-a-`)),
    wsB: mkdtempSync(join(tmpdir(), `cucode-compact-${label}-b-`)),
  };
}

function spawn(cwd: string, home: string, args: string[] = [], triggerPercent = "25") {
  let output = "";
  const proc = Bun.spawn(["bun", main, ...args], {
    cwd,
    env: {
      ...process.env,
      CUCODE_HOME: home,
      USERPROFILE: home,
      CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
      CUCODE_MODEL: "mock-model",
      // trigger = min(window * percent, window - reserve); the keep window is
      // deliberately larger than the trigger, which is the configuration that
      // used to have its context shaved down to a single turn.
      CUCODE_MAX_CONTEXT: "4096",
      CUCODE_CONTEXT_RESERVE: "64",
      CUCODE_COMPACT_TRIGGER_PERCENT: triggerPercent,
      CUCODE_COMPACT_KEEP_TOKENS: "600",
      CUCODE_SHELL: "bash",
      CUCODE_DEBUG: "0",
    },
    terminal: { cols: 100, rows: 30, data(_t, d) { output += d.toString(); } },
  });
  // Dismiss the startup chooser only after it has rendered. A resumed process
  // does not show the chooser and is ready immediately.
  const ready = args.some((arg) => arg === "--resume" || arg === "-r")
    ? Promise.resolve()
    : (async () => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          if (stripAnsi(output).includes("choose a mode")) {
            try { proc.terminal!.write("\r"); } catch { return; }
            return;
          }
          await wait(50);
        }
      })();
  return { proc, ready, get output() { return output; } };
}

/** Newest saved session record in an isolated settings home. */
function newestRecord(home: string): any {
  const dir = join(home, ".cucode", "sessions");
  const records = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".json"))
        .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")))
    : [];
  records.sort((a: any, b: any) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return records[0];
}

const wire = () =>
  chatBodies.length
    ? String((chatBodies[chatBodies.length - 1].messages ?? []).map((m: any) => m.content).join("\n"))
    : "";
const seen = (text: string) => MARKERS.filter((m) => text.includes(`MARKER-${m}`)).length;
const entriesText = (record: any): string =>
  (record?.entries ?? []).map((e: any) => String(e.text ?? "")).join("\n");
const msgsText = (record: any): string =>
  (record?.messages ?? []).map((m: any) => String(m.content ?? "")).join("\n");

async function waitUntil(fn: () => boolean, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return true;
    await wait(150);
  }
  return fn();
}

/** Wait for a prompt's turn to finish and its session record to be saved. */
async function waitTurnEnd(home: string, needle: string, timeoutMs = 8000): Promise<void> {
  await waitUntil(() => {
    const rec = newestRecord(home);
    const msgs = rec?.messages ?? [];
    const idx = msgs.findIndex((m: any) => String(m.content ?? "").includes(needle));
    return (
      idx >= 0 &&
      msgs.slice(idx + 1).some((m: any) => m.role === "assistant" && String(m.content ?? "").startsWith("reply-"))
    );
  }, timeoutMs);
}

function teardown(h: Homes): void {
  for (const dir of [h.home, h.wsA, h.wsB]) rmSync(dir, { recursive: true, force: true });
}

// --- Phase A: the summarizer refuses every request -------------------------
summarizerDown = true;
const homesA = freshHomes("fallback");
{
  chatBodies = [];
  summaryReqs = 0;
  summaryTranscriptChars = [];
  const run = spawn(homesA.wsA, homesA.home);
  await run.ready;
  for (const marker of MARKERS) {
    run.proc.terminal!.write(`${promptFor(marker)}\r`);
    await waitTurnEnd(homesA.home, `MARKER-${marker}`);
  }
  const clean = stripAnsi(run.output);
  if (process.env.SHOW_OUT) console.log("PHASE A CLEAN TAIL:", clean.slice(-2500));
  run.proc.terminal!.write("/quit\r");
  await run.proc.exited;

  const record = newestRecord(homesA.home);
  const recordText = msgsText(record);
  const recordEntries = entriesText(record);

  check("phase A: compaction fired", recordEntries.includes("Context compaction"), `(notes: ${(recordEntries.match(/Context compaction/g) ?? []).length})`);
  check(
    "phase A: the dead summarizer is asked once per turn, not once per step",
    summaryReqs <= MARKERS.length,
    `(summarizer requests: ${summaryReqs} over ${MARKERS.length} turns)`,
  );
  check(
    "phase A: the transcript sent to the summarizer fits the window",
    summaryTranscriptChars.every((n) => n <= 4_300),
    `(largest transcript: ${Math.max(0, ...summaryTranscriptChars)} chars, budget 4,096)`,
  );
  check(
    "phase A: the loss is written down in the conversation itself",
    recordText.includes("Context compaction note:"),
    `(record messages: ${(record?.messages ?? []).length})`,
  );
  check(
    "phase A: the note names what is missing",
    /Context compaction note: \d+ earlier turn/.test(recordText),
  );
  check(
    "phase A: the recent working window survives the cut",
    seen(recordText) >= 2,
    `(turns kept in the record: ${seen(recordText)}/${MARKERS.length})`,
  );

  // The chat note tells the user about both measurements and the failure.
  check(
    "phase A: the report labels its numbers and names the failure",
    /request tokens -> ~[\d,]+ estimated tokens kept/.test(recordEntries) &&
      recordEntries.includes("summary failed"),
  );
}

// --- Phase B: a failed summary costs nothing when no room is needed, and
//     whatever it does cost can be rolled back ------------------------------
{
  // A folder with no tab layout of its own, and the trigger percent raised to
  // 99 (budget 4,032 estimated tokens) so nothing cuts until it truly must.
  const run = spawn(homesA.wsB, homesA.home, [], "99");
  await run.ready;
  for (const marker of ["ONE", "TWO", "THREE", "FOUR"]) {
    run.proc.terminal!.write(`${promptFor(marker, 60)}\r`);
    await waitTurnEnd(homesA.home, `MARKER-${marker}`);
  }
  chatBodies = [];
  run.proc.terminal!.write("/compact\r");
  await waitUntil(() => entriesText(newestRecord(homesA.home)).includes("Compaction complete"));
  run.proc.terminal!.write("still all there?\r");
  await waitTurnEnd(homesA.home, "still all there?");
  const afterManual = wire();
  check(
    "phase B: a failed summary does not delete turns that still fit",
    afterManual.includes("MARKER-ONE") && afterManual.includes("MARKER-FOUR"),
    `(turns in the request: ${seen(afterManual)}/4)`,
  );
  const manualEntries = entriesText(newestRecord(homesA.home));
  check(
    "phase B: the failed summary is still reported in chat",
    manualEntries.includes("summary failed"),
    `(mentions: compaction=${manualEntries.includes("Compaction complete")} ` +
      `busy=${manualEntries.includes("Wait for the current reply")})`,
  );

  // Push the window genuinely over budget: now the cut happens, with a note.
  for (const marker of ["FIVE", "SIX", "SEVEN", "EIGHT", "NINE"]) {
    run.proc.terminal!.write(`${promptFor(marker, 90)}\r`);
    await waitTurnEnd(homesA.home, `MARKER-${marker}`);
  }
  chatBodies = [];
  run.proc.terminal!.write("and now?\r");
  await waitTurnEnd(homesA.home, "and now?");
  const afterCut = wire();
  check(
    "phase B: an over-budget window still gets cut",
    !afterCut.includes("MARKER-ONE"),
    `(turns still in the request: ${seen(afterCut)})`,
  );
  check("phase B: the cut says what is missing", afterCut.includes("Context compaction note:"));

  // Checked against the saved record: the restored window is itself over the
  // trigger, so the next turn compacts again - which is correct behavior, and
  // would blur a wire-level assertion. The snapshot is the window as it stood
  // when the cut happened, so the honest claim is "more turns came back, and
  // the earliest one is among them".
  const beforeRestore = seen(msgsText(newestRecord(homesA.home)));
  run.proc.terminal!.write("/compact restore\r");
  await waitUntil(() => {
    const rec = newestRecord(homesA.home);
    return entriesText(rec).includes("restored from the pre-compaction snapshot") && msgsText(rec).includes("MARKER-ONE");
  });
  const restoredRecord = newestRecord(homesA.home);
  const restoredText = msgsText(restoredRecord);
  check(
    "phase B: /compact restore puts the deleted turns back",
    restoredText.includes("MARKER-ONE") && seen(restoredText) > beforeRestore,
    `(turns in the session: ${beforeRestore} -> ${seen(restoredText)}, messages: ${(restoredRecord?.messages ?? []).length})`,
  );
  check(
    "phase B: the restore is reported in chat",
    entriesText(restoredRecord).includes("restored from the pre-compaction snapshot"),
  );
  if (process.env.SHOW_OUT) console.log("PHASE B KEY LINES:", stripAnsi(run.output).split("\n").filter((l) => /restored|Cannot restore|Queued|Compaction|summary failed|and now|Context compaction/.test(l)).join("\n"));
  run.proc.terminal!.write("/quit\r");
  await run.proc.exited;
}

// --- Phase C: control, summarizer working ----------------------------------
const homesC = freshHomes("summarized");
{
  summarizerDown = false;
  chatBodies = [];
  summaryReqs = 0;
  summaryTranscriptChars = [];
  const run = spawn(homesC.wsA, homesC.home);
  await run.ready;
  for (const marker of MARKERS) {
    run.proc.terminal!.write(`${promptFor(marker)}\r`);
    await waitTurnEnd(homesC.home, `MARKER-${marker}`);
  }
  check(
    "phase C: a working summarizer is still sent a bounded transcript",
    summaryReqs > 0 && summaryTranscriptChars.every((n) => n <= 4_300),
    `(requests: ${summaryReqs}, largest: ${Math.max(0, ...summaryTranscriptChars)} chars)`,
  );
  run.proc.terminal!.write("/quit\r");
  await run.proc.exited;

  const record = newestRecord(homesC.home);
  const recordText = msgsText(record);
  check(
    "phase C: notes replace the older turns instead of a loss note",
    recordText.includes("Earlier conversation summary") && !recordText.includes("Context compaction note:"),
    `(record messages: ${(record?.messages ?? []).length}, turns kept: ${seen(recordText)})`,
  );

  // `--resume last` in a folder that has no tab layout of its own.
  chatBodies = [];
  const resumed = spawn(homesC.wsB, homesC.home, ["--resume", "last"]);
  await waitUntil(() => stripAnsi(resumed.output).includes("Resumed session"));
  check("phase C: resume last finds the session", stripAnsi(resumed.output).includes("Resumed session"));
  resumed.proc.terminal!.write("what did we do so far\r");
  await waitTurnEnd(homesC.home, "what did we do so far");
  check(
    "phase C: the resumed session still gets its handoff notes",
    wire().includes("Earlier conversation summary"),
    `(turns visible verbatim: ${seen(wire())}/${MARKERS.length})`,
  );
  resumed.proc.terminal!.write("/quit\r");
  await resumed.proc.exited;
}

teardown(homesA);
teardown(homesC);
server.stop(true);

for (const line of results) console.log(line);
console.log(`${results.filter((r) => r.startsWith("OK")).length}/${results.length} checks passed`);
