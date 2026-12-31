// Parallel tool calls smoke: one assistant response issuing two shell
// commands must run them CONCURRENTLY, not back to back. Each command
// stamps its start and end (ms) into a file; if the intervals overlap,
// they ran in parallel. Sequential execution would always give
// end(a) <= start(b). The shared 16-task budget is unit-tested in
// taskpool.test.ts / shell.test.ts; this checks the turn loop wiring.
export {};
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const encoder = new TextEncoder();
const PORT = 43293;

const toolCall = (index: number, id: string, command: string) =>
  JSON.stringify({
    choices: [
      {
        index: 0,
        delta: {
          role: "assistant",
          tool_calls: [
            {
              index,
              id,
              type: "function",
              function: { name: "shell", arguments: JSON.stringify({ command }) },
            },
          ],
        },
      },
    ],
  });

let chatCount = 0;
const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("not found", { status: 404 });
    const body = await req.text();
    // Capability probes use non-streaming JSON requests. They are not the
    // scripted prompt and must not consume its tool-call response.
    if (!body.includes('"stream":true')) {
      return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), {
        headers: { "content-type": "application/json" },
      });
    }
    const sse = (lines: string[]) =>
      new Response(
        encoder.encode(lines.map((l) => `data: ${l}\n\n`).join("") + "data: [DONE]\n\n"),
        { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } },
      );
    // The auto-titler's call must not consume a chat turn.
    if (body.includes("title coding-agent sessions")) {
      return sse([
        JSON.stringify({ choices: [{ index: 0, delta: { content: "parallel smoke" } }] }),
        JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
      ]);
    }
    chatCount += 1;
    if (chatCount === 1) {
      // Two shell calls in one response: each stamps start (s), sleeps,
      // stamps end. Plain second stamps + a 1.5s sleep: parallel runs share
      // a second at both ends (overlap), sequential ones never do. This
      // stays correct even where date's %N precision is zeroed (MSYS2).
      const stamp = (file: string) =>
        `(date +%s; sleep 1.5; date +%s) > ${file}`;
      return sse([
        toolCall(0, "pa", stamp("par-a.txt")),
        toolCall(1, "pb", stamp("par-b.txt")),
        JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] }),
      ]);
    }
    return sse([
      JSON.stringify({
        choices: [{ index: 0, delta: { content: "both stamps written" } }],
      }),
      JSON.stringify({
        choices: [
          { index: 0, delta: {}, finish_reason: "stop" },
        ],
      }),
    ]);
  },
});

const profile = mkdtempSync(join(tmpdir(), "cucode-parallel-prof-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-parallel-ws-"));
const main = join(process.cwd(), "src", "main.ts");
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const strip = (s: string) =>
  s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;? ]*[A-Za-z]/g, "");

let output = "";
const proc = Bun.spawn(["bun", main], {
  cwd: workspace,
  env: {
    ...process.env,
    USERPROFILE: profile,
    CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/v1`,
    CUCODE_MODEL: "mock-model",
    CUCODE_MAX_CONTEXT: "4096",
  },
  terminal: { cols: 100, rows: 30, data(_t, d) { output += d.toString(); } },
});

await wait(1500);
proc.terminal!.write("stamp both\r");
// Wait for the final answer, then a beat for the files to be complete.
for (let i = 0; i < 60 && !strip(output).includes("both stamps written"); i += 1) {
  await wait(250);
}
await wait(400);
proc.terminal!.write("/quit\r");
await Promise.race([proc.exited, wait(4000)]);

const readPair = (file: string): [number, number] | null => {
  const path = join(workspace, file);
  if (!existsSync(path)) return null;
  const nums = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((n) => n.trim())
    .filter((n) => n !== "")
    .map(Number)
    .filter((n) => Number.isFinite(n));
  return nums.length >= 2 ? [nums[0], nums[nums.length - 1]] : null;
};

const results: string[] = [];
const check = (name: string, pass: boolean) =>
  results.push(`${pass ? "✓" : "✗"} ${name}`);

const a = readPair("par-a.txt");
const b = readPair("par-b.txt");
check("both commands ran and stamped", !!a && !!b);
if (a && b) {
  // Parallel: each command's window overlaps the other's. Sequential would
  // put one fully before the other.
  check(
    "the two shell calls overlapped (ran in parallel)",
    a[0] < b[1] && b[0] < a[1],
  );
}
check("both results reached the model", strip(output).includes("both stamps written"));

server.stop(true);
for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);
rmSync(workspace, { recursive: true, force: true });
rmSync(profile, { recursive: true, force: true });
