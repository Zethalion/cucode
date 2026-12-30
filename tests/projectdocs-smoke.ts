// Project docs smoke: AGENTS.md and HANDOVER.md in the workspace are ingested
// automatically, and the two prompt-cache routes behave as specified.
//
// 1. Fresh session: the files ride in the SYSTEM HEAD of the first request,
//    before the user message - AGENTS.md framed as rules, HANDOVER.md as the
//    work file.
// 2. Mid-session edit: after a user turn exists the head stays byte-frozen;
//    the changed content arrives as a SYSTEM MESSAGE AT THE END of the next
//    request instead, and the head of that request is identical to the first.
export {};
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43313;

interface WireMsg {
  role: string;
  content?: string;
}
const requests: WireMsg[][] = [];

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const msgs = (JSON.parse(await req.text()).messages ?? []) as WireMsg[];
    requests.push(msgs);
    const allText = msgs.map((m) => (typeof m.content === "string" ? m.content : "")).join("\n");
    const text = allText.includes("You title coding-agent sessions")
      ? "project docs smoke"
      : "ack";
    return new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`));
          c.enqueue(encoder.encode('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n'));
          c.enqueue(encoder.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
    );
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-projectdocs-profile-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-projectdocs-ws-"));
// The files exist before cucode starts: session one must ingest them into
// its head before its very first prompt ships.
writeFileSync(join(workspace, "AGENTS.md"), "RULES-ONE: never push to upstream.");
writeFileSync(join(workspace, "HANDOVER.md"), "STATE-ONE: phase 1 complete.");

let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: { cols: 100, rows: 30, data: (_t, d) => { output += d.toString(); } },
  stdout: "ignore",
  stderr: "ignore",
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clean = (s: string) => s.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");
const results: string[] = [];
const check = (name: string, pass: boolean) => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) process.exitCode = 1;
};
const waitFor = async (fn: () => boolean, ms = 12_000): Promise<boolean> => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await wait(50);
  }
  return false;
};
const screenNow = async (): Promise<string> => {
  proc.terminal!.resize(99, 30);
  await wait(250);
  proc.terminal!.resize(100, 30);
  await wait(250);
  return clean(output.slice(output.lastIndexOf("\x1b[2J")));
};

await wait(1400);

// Speed probes and the titler ride the same endpoint with single-user bodies:
// conversation requests are found by their prompt text, never by position.
const convRequest = (needle: string): WireMsg[] | undefined =>
  requests.find((m) => m.some((x) => x.role === "user" && (x.content ?? "").includes(needle)));
const systemHead = (msgs: WireMsg[] | undefined): string =>
  msgs?.find((m) => m.role === "system")?.content ?? "";

// --- 1. Fresh session: docs in the head of the first conversation request ---
proc.terminal!.write("first prompt\r");
check("the first conversation request shipped", await waitFor(() => convRequest("first prompt") !== undefined));
const first = convRequest("first prompt") ?? [];
const head = systemHead(first);
const userIdx = first.findIndex((m) => m.role === "user");
check("AGENTS.md rode in the system head, framed as rules", head.includes("RULES-ONE") && head.includes("Project rules from AGENTS.md"));
check("HANDOVER.md rode in the system head, framed as the work file", head.includes("STATE-ONE") && head.includes("Work file HANDOVER.md"));
check("the docs head precedes the user message on the wire", first[0]?.role === "system" && userIdx > 0);

// --- 2. Mid-session edit: head frozen, change rides the tail ---
await wait(600); // let the titler finish so the next turn starts clean
const headBefore = head;
writeFileSync(join(workspace, "HANDOVER.md"), "STATE-TWO: phase 2 mid-flight.");
proc.terminal!.write("second prompt\r");
check("the second conversation request shipped", await waitFor(() => convRequest("second prompt") !== undefined));
const second = convRequest("second prompt") ?? [];
const headAfter = systemHead(second);
check("the system head stayed byte-identical across the edit", headAfter === headBefore && !headAfter.includes("STATE-TWO"));
// The docs note is appended just before the freshest user turn: everything
// before that turn is history; the note must be a system message inside it.
const lastUser = [...second].reverse().findIndex((m) => m.role === "user");
const tailNote = second
  .slice(0, second.length - lastUser)
  .filter((m) => m.role === "system" && (m.content ?? "").startsWith("Project docs changed"));
const docsNote = tailNote[tailNote.length - 1]?.content ?? "";
check("the change arrived as a tail system note carrying the new state", docsNote.includes("STATE-TWO: phase 2 mid-flight.") && docsNote.includes("Project docs changed this session:"));
check("the tail note replaced nothing stale: exactly one docs note exists", tailNote.length === 1);
check("the tail note carries both files in their roles", docsNote.includes("RULES-ONE") && docsNote.includes("Work file HANDOVER.md"));
check("the head never absorbed the edit", !headAfter.includes("STATE-TWO"));

proc.terminal!.write("\x03"); // quit
await wait(400);
proc.kill();
server.stop();

console.log(results.join("\n"));
console.log(`requests=${requests.length}`);
process.exit(process.exitCode ?? 0);
