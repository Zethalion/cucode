// Shift+Enter smoke: "\r\n" arriving as one chunk must insert a newline
// (box grows, nothing sent); a bare "\r" submits the whole multi-line text.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PORT = 43268;
const encoder = new TextEncoder();
const requests: { content: string }[] = [];

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("x", { status: 404 });
    const body = await req.json();
    const msgs = body.messages ?? [];
    // The auto-titler fires its own small call after the turn; it is not a
    // prompt send, so the smoke only counts conversation requests.
    const tail = String(msgs.at(-1)?.content ?? "");
    if (tail.startsWith("You title coding-agent sessions")) {
      const tlines = [
        'data: {"choices":[{"index":0,"delta":{"content":"draft titles"}}]}',
        'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}}',
        "data: [DONE]",
      ];
      return new Response(encoder.encode(tlines.join("\n") + "\n"), {
        headers: { "content-type": "text/event-stream" },
      });
    }
    // Startup capacity probe is a one-message side call; not a prompt send.
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(encoder.encode('{"choices":[{"message":{"content":"ok"}}]}'), {
        headers: { "content-type": "application/json" },
      });
    }
    const lastUser = [...msgs].reverse().find((m: any) => m.role === "user");
    requests.push({ content: String(lastUser?.content ?? "") });
    const lines = [
      'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":1,"total_tokens":11}}',
      "data: [DONE]",
    ];
    return new Response(encoder.encode(lines.join("\n") + "\n"), {
      headers: { "content-type": "text/event-stream" },
    });
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-shiftenter-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-shiftenter-profile-"));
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

try {
  let output = "";
  const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
    cwd: workspace,
    env,
    terminal: { cols: 90, rows: 30, data: (_t, d) => { output += d.toString(); } },
  });
  await wait(1500);

  // Phase 1: two Shift+Enters build a three-line draft without sending.
  proc.terminal!.write("first\nsecond\nthird");
  await wait(600);
  check("shift-enter never sends", requests.length === 0);
  check("box shows all three lines", output.includes("first") && output.includes("second") && output.includes("third"));

  // Phase 2: bare Enter submits the whole draft as one message.
  proc.terminal!.write("\r");
  await wait(1500);
  check("enter sends once", requests.length === 1);
  check(
    "sent text keeps the newlines",
    requests[0]?.content === "first\nsecond\nthird",
  );

  // Phase 3: eleven lines — the box caps at ten rows and scrolls with the
  // cursor, still without sending anything.
  const many = Array.from({ length: 11 }, (_, i) => `row${String(i + 1).padStart(2, "0")}`);
  proc.terminal!.write(many.join("\n"));
  await wait(800);
  check("still nothing sent while drafting", requests.length === 1);
  check("newest line visible after cap", output.includes("row11"));

  // The draft still holds the eleven lines: Ctrl-C on an idle composer exits
  // without submitting it as a prompt.
  proc.terminal!.write("\x03");
  await proc.exited;
} finally {
  server.stop(true);
  rmSync(workspace, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
;
