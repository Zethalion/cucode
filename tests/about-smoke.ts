// Wordmark → config menu → About smoke: clicking "cucode" (row 1, cols 1-6)
// opens the config menu; the About tab shows version, build, the GitHub page
// and the release-check verdict. The mock plays GitHub's releases API.
export {};
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const PORT = 43269;
const encoder = new TextEncoder();
let releaseRequests = 0;

const server = Bun.serve({
  port: PORT,
  async fetch(req) {
    releaseRequests += 1;
    return new Response(JSON.stringify({ tag_name: "v9.9.9" }), {
      headers: { "content-type": "application/json" },
    });
  },
});

const workspace = mkdtempSync(join(tmpdir(), "cucode-about-"));
const profile = mkdtempSync(join(tmpdir(), "cucode-about-profile-"));
const env = {
  ...process.env,
  USERPROFILE: profile,
  CUCODE_PROVIDER_URL: `http://127.0.0.1:${PORT}/unused`,
  CUCODE_MODEL: "mock-model",
  CUCODE_MAX_CONTEXT: "4096",
  CUCODE_RELEASES_URL: `http://127.0.0.1:${PORT}/releases/latest`,
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: { name: string; pass: boolean }[] = [];
function check(name: string, pass: boolean): void {
  results.push({ name, pass });
  console.log(`${pass ? "✓" : "✗"} ${name}`);
}
const click = (x: number) => `\x1b[<0;${x};1M\x1b[<0;${x};1m`;

try {
  let output = "";
  const proc = Bun.spawn(["bun", join(process.cwd(), "src", "main.ts")], {
    cwd: workspace,
    env,
    terminal: { cols: 90, rows: 30, data: (_t, d) => { output += d.toString(); } },
  });
  await wait(2000); // startup + release check round-trip
  check("release check ran at startup", releaseRequests >= 1);

  // Click the wordmark: the config menu opens.
  proc.terminal!.write(click(3));
  await wait(500);
  check("wordmark click opened the menu", output.includes("[Connection]"));

  // Walk to the About tab (last group) with the right arrow: press until it
  // shows, so the check survives future config-menu groups being added.
  for (let i = 0; i < 10 && !output.includes("[About]"); i += 1) {
    proc.terminal!.write("\x1b[C");
    await wait(120);
  }
  await wait(400);
  check("about tab shown", output.includes("[About]"));
  check("github page listed", output.includes("github.com/Zethalion/cucode"));
  check("newer release reported", output.includes("NEW v9.9.9"));
  // Version row must show whatever package.json currently says, so the
  // check survives future version bumps.
  const pkgVersion = (JSON.parse(readFileSync("package.json", "utf8")) as { version: string })
    .version;
  check(
    "version row present",
    new RegExp(`\\bVersion\\b\\s+${pkgVersion.replace(/\./g, "\\.")}`).test(
      output.replace(/\x1b\[[0-9;]*m/g, ""),
    ),
  );

  // Clicking the wordmark again closes the menu (discarding edits).
  const beforeClose = output.length;
  proc.terminal!.write(click(3));
  await wait(400);
  check("second click closed the menu", !output.slice(beforeClose).includes("[About]"));

  proc.terminal!.write("/quit\r");
  await proc.exited;
} finally {
  server.stop(true);
  rmSync(workspace, { recursive: true, force: true });
  rmSync(profile, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
