// Workspace boundary smoke: cucode was called for one folder. Inside it the
// model acts freely; a write outside that folder stops at a clear permission
// prompt, and the answer the user gives decides what happens next.
//
//   n / Esc  refuse: nothing is written, and the model reads a refusal it can act on
//   y        allow this one call
//   a        allow this call and every later write into that folder (tab-only)
//
// Reads outside stay free but are announced once per new directory, a shell
// redirect outside is treated as a write, and /outside status/forget report and
// reset what the tab has approved.
export {};
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Isolated settings home: like every other smoke here, the run gets its own
// config/sessions/logs home so it cannot touch a real session.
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
const PORT = 43931;

// The workspace the app is called for, and an empty "outside" folder next to
// it: a file appearing there can only be the app's doing.
const workspace = mkdtempSync(join(tmpdir(), "cucode-boundary-ws-"));
const outside = mkdtempSync(join(tmpdir(), "cucode-boundary-out-"));
// A second outside folder for the shell case: the first one is already
// approved by the time the shell runs, so it could not prove the ask.
const outside2 = mkdtempSync(join(tmpdir(), "cucode-boundary-out2-"));
const outsideFile = join(outside, "readable.txt");
writeFileSync(outsideFile, "outside content\n");
// Forward slashes: bash strips the backslashes of a Windows path, and the
// command then lands somewhere nobody intended.
const shellTarget = join(outside2, "via-shell.txt").replace(/\\/g, "/");

/** Only a boundary prompt renders this answer line, so it is the ask marker. */
const ASK = "[y] once · [a] always this folder";

function toolCall(name: string, args: unknown): Response {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(
        encoder.encode(
          `data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":${JSON.stringify(
            name,
          )},"arguments":${JSON.stringify(JSON.stringify(args))}}}]}}]}\n\n` +
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n',
        ),
      );
      c.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

function textReply(text: string): Response {
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(
        encoder.encode(
          `data: {"choices":[{"index":0,"delta":{"content":${JSON.stringify(text)}}}]}\n\n` +
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":20,"completion_tokens":3,"total_tokens":23}}\n\n' +
            "data: [DONE]\n\n",
        ),
      );
      c.close();
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream" } });
}

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.json();
    const text = JSON.stringify(body);
    if (text.includes("title coding-agent sessions")) return textReply("boundary smoke");
    // Only a request whose newest message is a tool result is the model's
    // follow-up: older tool results stay in the history, and keying off them
    // would answer every later prompt with "done" instead of a tool call.
    if ((body.messages ?? []).at(-1)?.role === "tool") return textReply("done");

    const lastUser = [...(body.messages ?? [])].reverse().find((m: any) => m.role === "user");
    const prompt = String(lastUser?.content ?? "");
    if (process.env.SHOW_OUT) {
      console.log(`MOCK prompt=${JSON.stringify(prompt.slice(0, 60))}`);
    }
    const marker = /WRITE-OUTSIDE[- ](\w+)/.exec(prompt)?.[1];
    if (marker) {
      if (process.env.SHOW_OUT) console.log(`MOCK → write_file note-${marker}.txt`);
      return toolCall("write_file", { path: join(outside, `note-${marker}.txt`), content: `note ${marker}` });
    }
    if (prompt.includes("WRITE-INSIDE")) return toolCall("write_file", { path: "inside.txt", content: "inside" });
    if (prompt.includes("READ-OUTSIDE")) return toolCall("read_file", { path: outsideFile });
    if (prompt.includes("SHELL-OUTSIDE")) {
      return toolCall("shell", { command: `echo hi > ${shellTarget}` });
    }
    return textReply("ok");
  },
});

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

let output = "";
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_SHELL: "bash",
  },
  terminal: { cols: 110, rows: 32, data(_t, d) { output += d.toString(); } },
});

const type = (s: string) => proc.terminal!.write(s);
const shown = () => stripAnsi(output);
/**
 * Assertions look at what the app printed AFTER the prompt was sent: the
 * transcript redraws the same rows many times, so counting matches across the
 * whole session measures the frame rate, not the events.
 */
const askedSince = (mark: number) => stripAnsi(output.slice(mark)).includes(ASK);

async function waitForBoundary(timeoutMs = 8000): Promise<boolean> {
  const mark = lastMark;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (askedSince(mark)) return true;
    await wait(150);
  }
  return false;
}

let lastMark = 0;
const mark = () => {
  lastMark = output.length;
};

await wait(1500);

// 1. A write inside the folder runs free.
mark();
type("WRITE-INSIDE one\r");
await wait(2200);
check("a write inside the workspace never asks", !askedSince(lastMark));
check("the inside write landed", existsSync(join(workspace, "inside.txt")));

// 2. A write outside asks; `n` refuses and writes nothing.
mark();
type("WRITE-OUTSIDE denied\r");
const askedDenied = await waitForBoundary();
const deniedShown = stripAnsi(output.slice(lastMark));
if (process.env.SHOW_OUT) {
  console.log("--- frame after the outside ask ---");
  console.log(shown().slice(-1400));
  console.log("--- raw tail ---");
  console.log(JSON.stringify(output.slice(-400)));
}
check("a write outside the workspace asks first", askedDenied);
check(
  "the ask names the file and what answering means",
  deniedShown.includes("note-denied.txt") && deniedShown.includes("[N] deny"),
);
type("n");
await wait(1800);
check("refusing leaves no file behind", !existsSync(join(outside, "note-denied.txt")));
check(
  "the model is told why it stopped",
  stripAnsi(output.slice(lastMark)).includes("The user declined this write outside"),
);

// 3. `y` allows exactly this call.
mark();
type("WRITE-OUTSIDE once\r");
const askedOnce = await waitForBoundary();
check("an unapproved outside write asks again after a refusal", askedOnce);
type("y");
await wait(2000);
check("`y` writes that one file", existsSync(join(outside, "note-once.txt")));

// 4. `a` approves the folder: the next write into it is silent.
mark();
type("WRITE-OUTSIDE granted\r");
check("an unapproved outside write asks before `a`", await waitForBoundary());
type("a");
await wait(2000);
check("`a` writes the file", existsSync(join(outside, "note-granted.txt")));
check(
  "`a` announces the approval, so the later silence is explained",
  stripAnsi(output.slice(lastMark)).includes("approved for this tab"),
);

mark();
type("WRITE-OUTSIDE silent\r");
await wait(3000);
check("after `a`, the same folder is not asked about again", !askedSince(lastMark));
check("the later write landed without a prompt", existsSync(join(outside, "note-silent.txt")));

// 5. The shell is not a side door: a redirect outside asks too. `outside` was
// already approved by `a` above, so this targets a fresh outside folder.
mark();
type("SHELL-OUTSIDE run\r");
const askedShell = await waitForBoundary();
check("a shell redirect outside an approved folder still asks", askedShell);
check("the shell ask explains the redirect", stripAnsi(output.slice(lastMark)).includes("output redirect"));
type("y");
await wait(2500);
check("the approved shell command ran", existsSync(join(outside2, "via-shell.txt")));

// 6. Reads outside stay free, and are announced once per directory.
mark();
type("READ-OUTSIDE file\r");
await wait(2800);
const readDelta = stripAnsi(output.slice(lastMark));
check("reading outside the workspace does not ask", !askedSince(lastMark));
check(
  "the first read in a new outside folder is announced",
  readDelta.includes("reading outside the workspace:") && readDelta.includes("reads are free"),
);

// 7. /outside reports the boundary and what this tab approved.
mark();
type("/outside status\r");
await wait(1000);
const status = stripAnsi(output.slice(lastMark));
check(
  "/outside status shows the mode and the rules",
  status.includes("workspace mode:") && status.includes("writes outside:") && status.includes("reads outside:"),
);
check("/outside status lists the approved folder", status.includes("approved here:") && !status.includes("approved here:   none"));

mark();
type("/outside forget\r");
await wait(900);
check("/outside forget clears this tab's approvals", stripAnsi(output.slice(lastMark)).includes("Forgot 1 approved directory"));

type("/quit\r");
await proc.exited;
server.stop(true);

const outsideLeft = readdirSync(outside).sort();
check(
  "outside holds exactly the approved writes, never the refused one",
  outsideLeft.join(",") === "note-granted.txt,note-once.txt,note-silent.txt,readable.txt",
  `(${outsideLeft.join(", ")})`,
);
check(
  "the shell wrote outside only after its own yes",
  readdirSync(outside2).join(",") === "via-shell.txt",
  `(${readdirSync(outside2).join(", ") || "empty"})`,
);
const insideLeft = readdirSync(workspace).sort();
check("the workspace gained only its own file", insideLeft.join(",") === "inside.txt", `(${insideLeft.join(", ")})`);

for (const line of results) console.log(line);
console.log(`${results.filter((r) => r.startsWith("OK")).length}/${results.length} checks passed`);

rmSync(workspace, { recursive: true, force: true });
rmSync(outside, { recursive: true, force: true });
rmSync(outside2, { recursive: true, force: true });
