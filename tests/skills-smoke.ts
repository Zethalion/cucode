// Skills injection smoke: a fresh session's first request carries the
// compact three-section skill index (global + workspace roots, states from
// the saved config) but never a skill body, and the skill tool is offered.
// The mock provider records every system message and tool list it sees.
export {};
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const profile = mkdtempSync(join(tmpdir(), "cucode-skills-profile-"));
const workspace = mkdtempSync(join(tmpdir(), "cucode-skills-ws-"));

const globalSkills = join(profile, ".cucode", "skills");
for (const [dir, text] of [
  ["pdf-report", "---\nname: pdf-report\ndescription: house style for pdf reports\n---\n# PDF\nBODY-PDF-MARKER embed the logo.\n"],
  ["legacy-tool", "---\nname: legacy-tool\ndescription: legacy deploy tooling\n---\nBODY-LEGACY-MARKER\n"],
  ["old-thing", "---\nname: old-thing\ndescription: retired importer\n---\nBODY-OLD-MARKER\n"],
] as const) {
  mkdirSync(join(globalSkills, dir), { recursive: true });
  writeFileSync(join(globalSkills, dir, "SKILL.md"), text);
}
mkdirSync(join(workspace, ".cucode", "skills"), { recursive: true });
writeFileSync(
  join(workspace, ".cucode", "skills", "ws-helper.md"),
  "Workspace helper skill: tidy the logs.\nBODY-WS-MARKER\n",
);
writeFileSync(
  join(profile, ".cucode", "config.json"),
  JSON.stringify({
    skillsEnabled: true,
    skillStates: { "legacy-tool": "dormant", "old-thing": "disabled" },
  }),
);

const PORT = 43289;
const encoder = new TextEncoder();
const systemMessages: string[] = [];
let toolNames: string[] = [];

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    if (req.method !== "POST") return new Response("no", { status: 404 });
    const body = await req.json();
    const first = String(body.messages?.[0]?.content ?? "");
    const tail = String(body.messages?.at(-1)?.content ?? "");
    if (tail.startsWith("You title coding-agent sessions")) {
      return new Response(
        encoder.encode(
          'data: {"choices":[{"index":0,"delta":{"content":"skill talk"}}]}\n' +
            'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
            "data: [DONE]\n\n",
        ),
        { headers: { "content-type": "text/event-stream" } },
      );
    }
    if (tail.startsWith("Reply with the single character ok")) {
      return new Response(encoder.encode('{"choices":[{"message":{"content":"ok"}}]}'), {
        headers: { "content-type": "application/json" },
      });
    }
    systemMessages.push(first);
    toolNames = (body.tools ?? []).map((t: any) => t.function?.name ?? "");
    return new Response(
      encoder.encode(
        'data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}\n' +
          'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":50,"completion_tokens":3,"total_tokens":53}}\n\n' +
          "data: [DONE]\n\n",
      ),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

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

await wait(1200);
proc.terminal!.write("first prompt\r");
await wait(1500);

const sys = systemMessages[0] ?? "";
check("one chat request seen", systemMessages.length >= 1);
check("available index lists the enabled skill", sys.includes("Available skills") && sys.includes("- pdf-report: house style for pdf reports"));
check("workspace root scanned", sys.includes("ws-helper"));
check("dormant index lists the dormant skill", sys.includes("Dormant skills") && sys.includes("legacy-tool"));
check("disabled index lists the disabled skill", sys.includes("Disabled skills") && sys.includes("- old-thing"));
check("no skill body read at session start", !sys.includes("BODY-PDF-MARKER") && !sys.includes("BODY-LEGACY-MARKER") && !sys.includes("BODY-OLD-MARKER") && !sys.includes("BODY-WS-MARKER"));
check("skill tool offered to the model", toolNames.includes("skill"));

proc.terminal!.write("/quit\r");
await proc.exited;
server.stop();

for (const line of results) console.log(line);
console.log(`\n${results.filter((r) => r.startsWith("✓")).length}/${results.length} checks passed`);

for (const dir of [profile, workspace]) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Windows may hold files briefly; temp dirs get reaped.
  }
}
