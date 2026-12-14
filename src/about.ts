/**
 * Build identity and release updates for the About panel (config menu).
 * The app runs from source, so "the current build" is the package version
 * plus the git commit it was launched from; "a newer release" is the
 * latest tag published on GitHub.
 */
import { readFileSync } from "node:fs";
import { dirname } from "node:path";

export const GITHUB_URL = "https://github.com/Zethalion/cucode";

// Test hook: the smoke suite points this at its mock server.
const RELEASES_URL =
  process.env.CUCODE_RELEASES_URL ??
  "https://api.github.com/repos/Zethalion/cucode/releases/latest";

/** Package version from package.json; "0.0.0" when the file is missing. */
export function appVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    return typeof pkg.version === "string" && pkg.version ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function git(...args: string[]): string {
  try {
    const r = Bun.spawnSync(["git", ...args], {
      cwd: dirname(import.meta.dir),
      stdout: "pipe",
      stderr: "ignore",
    });
    if (r.exitCode !== 0) return "";
    return String(r.stdout ?? "").trim();
  } catch {
    return "";
  }
}

/** "463bebc · 2026-12-14" or "source" when git metadata is unavailable. */
export function buildInfo(): string {
  const hash = git("rev-parse", "--short", "HEAD");
  if (!hash) return "source";
  const date = git("log", "-1", "--format=%cd", "--date=short");
  const dirty = git("status", "--porcelain") ? " · modified" : "";
  return [hash, date].filter(Boolean).join(" · ") + dirty;
}

/** Semver-ish numeric comparison: is `candidate` a newer version than `current`? */
export function isNewer(candidate: string, current: string): boolean {
  const a = candidate.replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  const b = current.replace(/^v/, "").split(".").map((n) => Number(n) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** Latest release tag from the GitHub API; null when the check fails. */
export async function fetchLatestRelease(): Promise<string | null> {
  try {
    const res = await fetch(RELEASES_URL, {
      headers: { "user-agent": "cucode", accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { tag_name?: unknown };
    const tag = typeof json.tag_name === "string" ? json.tag_name.trim() : "";
    return tag || null;
  } catch {
    return null;
  }
}
