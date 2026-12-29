// Memory injection lifecycle smoke: the cross-session memory block rides in
// the system prompt of a FRESH session's first request, is dropped for the
// rest of the running session, and comes back after a compaction. The mock
// provider records every system message it sees.
export {};
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

// Point the memory store at a temp db BEFORE importing the module, then
// seed one record so the rendered block has a recognizable fact.
const profile = mkdtempSync(join(tmpdir(), "cucode-meminject-profile-"));
const memDir = join(profile, ".cucode");
process.env.CUCODE_MEMORY_DB = join(memDir, "memory.db");
process.env.CUCODE_MEMORY_MD = join(memDir, "MEMORY.md");
const { addMemory, closeMemoryDb } = await import("../src/memory");
addMemory({ content: "The lighthouse keeper prefers teal oil.", kind: "fact" });

const PORT = 43288;
const encoder = new TextEncoder();
const systemMessages: string[] = [];

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("no", { status: 404 });
    const body = await req.json();
    const first = String(body.messages?.[0]?.content ?? "");
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("You title coding-agent sessions")) {
      // Titler: answer and move on; not part of the conversation record.
      return new Response(
        encoder.encode(
          'data: {"choices":[{"index":0,"delta":{"content":"lighthouse talk"}}]}\n' +
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
            "data: [DONE]\n\n",
        ),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    if (tail.startsWith("Reply with the single character ok")) {
      // Startup capacity probe (stream:false, one user message): not a chat
      // request, so its "system" (actually first user) must not be recorded.
      return new Response(encoder.encode('{"choices":[{"message":{"content":"ok"}}]}'), {
        headers: { "content-type": "application/json" },
      });
    }
    systemMessages.push(first);
    return new Response(
      encoder.encode(
        `data: {"choices":[{"index":0,"delta":{"content":"ok ${systemMessages.length}"}}]}\n` +
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":3,"total_tokens":53}}\n\n' +
          "data: [DONE]\n\n",
      ),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-meminject-ws-"));
const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: { cols: 100, rows: 30, data: () => {} },
  stdout: "ignore",
  stderr: "ignore",
});

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: string[] = [];
const check = (name: string, pass: boolean) => {
  results.push(`${pass ? "✓" : "✗"} ${name}`);
  if (!pass) process.exitCode = 1;
};
const MARK = "[cross-session memory";

await wait(1200);
proc.terminal!.write("first prompt\r");
await wait(1200); // turn 1 done
proc.terminal!.write("second prompt\r");
await wait(1200); // turn 2 done
proc.terminal!.write("/compact\r");
await wait(1200); // compaction (or skip) done
proc.terminal!.write("third prompt\r");
await wait(1200); // turn 3 done

check("three chat requests seen", systemMessages.length >= 3);
check("fresh session injects memory", systemMessages[0]?.includes(MARK));
check("memory fact rode in request 1", systemMessages[0]?.includes("teal oil"));
// The prefix cache rule: once the session runs, the system message is
// frozen byte-for-byte (no drop, no refresh) until a compaction rewrites
// the conversation anyway.
check("running session keeps the prefix frozen", systemMessages[1] === systemMessages[0]);
check("compaction re-arms injection", systemMessages[2]?.includes(MARK));

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

// The test process opened the memory db too; close it before deleting.
closeMemoryDb();
for (const dir of [profile, workspace]) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows may still hold the sqlite file briefly; temp dirs get reaped.
  }
}
