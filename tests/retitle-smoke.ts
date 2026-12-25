// Legacy-resume re-titling smoke: a session that predates auto-naming
// (default timestamp name, no persisted titleState, already has history)
// used to stay timestamp-named forever - the prompt-cut title only fired on
// a session's very first prompt, and refineSessionTitle refused "default".
// Resume upgrades it to "heuristic", but startup does not spend a title
// request. The first user turn allows the titler to run, and every later turn
// end refreshes the name. The mock plays the titler and records each request.
export {};
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PORT = 43266;
const encoder = new TextEncoder();
const SESSION_ID = "a1111111-2222-3333-4444-555555555555";
const TITLE1 = "fix animated spinner";
const TITLE2 = "widen tab labels";

const titleRequests: string[] = [];
let titleCount = 0;
let completionCount = 0;

function sse(lines: string[]): Response {
  return new Response(encoder.encode(lines.join("\n") + "\n"), {
    headers: { "content-type": "text/event-stream" },
  });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("x", { status: 404 });
    const body = await req.json();
    completionCount += 1;
    const isTitle = String(body.messages?.at(-1)?.content ?? "").startsWith(
      "You title coding-agent sessions",
    );
    if (isTitle) {
      titleCount += 1;
      titleRequests.push(
        String(
          (body.messages ?? []).map((m: any) => String(m.content ?? "")).join("\n"),
        ),
      );
      const title = titleCount === 1 ? TITLE1 : TITLE2;
      return sse([
        `data: {"choices":[{"index":0,"delta":{"content":"${title}"}}]}`,
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":4,"total_tokens":14}}',
        "data: [DONE]",
      ]);
    }
    return sse([
      'data: {"choices":[{"index":0,"delta":{"content":"reply"}}]}',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":2,"total_tokens":12}}',
      "data: [DONE]",
    ]);
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-retitle-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-retitle-profile-"));

// Seed the legacy record: timestamp name, no titleState field, real history.
const sessionDir = join(profile, ".cucode", "sessions");
mkdirSync(sessionDir, { recursive: true });
const now = new Date().toISOString();
writeFileSync(
  join(sessionDir, `${SESSION_ID}.json`),
  JSON.stringify({
    id: SESSION_ID,
    name: "session 2026-12-13T18:46:18.122Z",
    createdAt: now,
    updatedAt: now,
    model: "mock-model",
    providerUrl: `http://127.0.0.1:${PORT}/v1`,
    tokensUsed: 100,
    messages: [
      { role: "system", content: "sys" },
      { role: "user", content: "please fix the animated spinner in the status bar" },
      { role: "assistant", content: "done, the spinner now ticks only while busy" },
    ],
    entries: [],
    history: ["please fix the animated spinner in the status bar"],
    queue: [],
  }),
);

const env = {
  ...process.env,
  USERPROFILE: profile,
  CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
  CUCODE_MODEL: "mock-model",
  CUCODE_MAX_CONTEXT: "4096",
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: { name: string; pass: boolean }[] = [];
function check(name: string, pass: boolean): void {
  results.push({ name, pass });
  console.log(`${pass ? "✓" : "✗"} ${name}`);
}

function diskName(): string {
  try {
    return String(JSON.parse(readFileSync(join(sessionDir, `${SESSION_ID}.json`), "utf8")).name);
  } catch {
    return "";
  }
}

try {
  // Phase 1: resume restores the session without starting a model exchange.
  let output = "";
  let proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts"), "--resume", SESSION_ID], {
    cwd: workspace,
    env,
    terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
  });
  await wait(2500);
  check("resume waits for the first prompt", titleCount === 0);
  check("no startup title request", titleRequests.length === 0);
  check("resume makes no startup exchange", completionCount === 0);

  // Phase 2: the first user turn allows title refinement at turn end.
  proc.terminal!.write("now widen the tab labels\r");
  await wait(2500);
  check("first prompt fires the titler", titleCount >= 1);
  check("title request saw the new prompt", titleRequests[0]?.includes("widen the tab labels") ?? false);

  // Phase 3: a later turn refreshes the title again.
  proc.terminal!.write("refresh the session title\r");
  await wait(2500);
  check("turn end re-titled", titleCount >= 2);
  check("second title saw the new prompt", titleRequests[1]?.includes("refresh the session title") ?? false);

  proc.terminal!.write("/quit\r");
  await proc.exited;
  check("first title renamed on disk then refreshed", diskName() === TITLE2);
  check("tab header showed the title", output.includes(TITLE1) || output.includes(TITLE2));
} finally {
  server.stop(true);
  rmSync(workspace, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
