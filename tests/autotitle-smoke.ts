// Session auto-naming: the first prompt titles the session immediately
// (heuristic cut), then a small model call refines it after the first reply.
// The mock provider plays the titler; the smoke verifies the request fires,
// the sanitized title lands in the transcript (/session show), and the
// session file on disk carries the new name.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
// Isolated settings home. A smoke that starts cucode in this folder without it
// restores the developer's own tab strip and session records from ~/.cucode,
// streams mock replies through them, and writes the result back over their
// history. CUCODE_HOME moves config, sessions, tabs, logs, memory and the PID
// registry together, so nothing the run does can touch a real session.
import { mkdtempSync as __mkHome, rmSync as __rmHome } from "node:fs";
import { tmpdir as __homeTmp } from "node:os";
import { join as __homeJoin } from "node:path";
const __SMOKE_HOME = __mkHome(__homeJoin(__homeTmp(), "cucode-smoke-home-"));
process.env.CUCODE_HOME = __SMOKE_HOME;
process.env.USERPROFILE = __SMOKE_HOME;
process.on("exit", () => {
  try {
    __rmHome(__SMOKE_HOME, { recursive: true, force: true });
  } catch {
    // A leftover temp home is the temp cleaner's problem, never the test's.
  }
});


const encoder = new TextEncoder();
const PORT = 43251;
const TITLE = "Tune the spinner indicator";
const requests: any[] = [];

function sse(lines: string[]): Response {
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) controller.enqueue(encoder.encode(line));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    requests.push(body);

    const isTitle = String(body.messages?.at(-1)?.content ?? "").startsWith(
      "You title coding-agent sessions",
    );
    // The titler gets a leading quote + trailing period to prove sanitization.
    const content = isTitle ? `"${TITLE}.` : "reply";

    return sse([
      `data: {"choices":[{"index":0,"delta":{"content":${JSON.stringify(content)}}}]}`,
      "\n",
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":5,"total_tokens":55}}',
      "\n",
      "data: [DONE]\n",
    ]);
  },
});

let output = "";
const proc = Bun.spawn(["bun", "src/main.ts"], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: {
    cols: 100,
    rows: 30,
    data(_term, data) {
      output += data.toString();
    },
  },
});

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

proc.terminal!.write("please fix the animated spinner in the status bar\r");
await wait(1500);
proc.terminal!.write("/session show\r");
await wait(700);
proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

const clean = output.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "");

const titleRequest = requests.find((body) =>
  String(body.messages?.at(-1)?.content ?? "").startsWith("You title coding-agent sessions"),
);
const titleSawFirstPrompt = Boolean(
  titleRequest &&
    (titleRequest.messages ?? []).some((m: any) =>
      String(m.content ?? "").includes("please fix the animated spinner"),
    ),
);

// The saved session record on disk must carry the refined title.
const dir = join(homedir(), ".cucode", "sessions");
let renamedOnDisk = false;
for (const file of readdirSync(dir)) {
  if (!file.endsWith(".json")) continue;
  try {
    const record = JSON.parse(readFileSync(join(dir, file), "utf8"));
    if (record.name === TITLE) renamedOnDisk = true;
  } catch {
    // ignore unreadable records
  }
}

const shownInChat = clean.includes(`session: ${TITLE}`);

console.log("--- checks ---");
console.log("title request sent:", Boolean(titleRequest));
console.log("title request saw first prompt:", titleSawFirstPrompt);
console.log("sanitized title shown in chat:", shownInChat);
console.log("session file renamed on disk:", renamedOnDisk);

const ok = titleRequest && titleSawFirstPrompt && shownInChat && renamedOnDisk;
if (!ok) {
  console.log("FAIL");
  process.exit(1);
}
console.log("PASS");
process.exit(0);
