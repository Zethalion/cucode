// Built-in updates plugin. Build identity remains in about.ts; this module
// owns release fetching, update state, and the About panel's Updates row.

import { appVersion, isNewer } from "../about";
import { state } from "../sessions";
import { drawNow } from "../render";
import type { PluginContext } from "../plugins";

export type ReleaseCheck =
  | { status: "ok"; tag: string }
  | { status: "none" }
  | { status: "error" };

const RELEASES_URL =
  process.env.CUCODE_RELEASES_URL ??
  "https://api.github.com/repos/Zethalion/cucode/releases/latest";

/** Latest release from the GitHub API. A 404 means no published releases. */
export async function fetchLatestRelease(): Promise<ReleaseCheck> {
  try {
    const res = await fetch(RELEASES_URL, {
      headers: { "user-agent": "cucode", accept: "application/vnd.github+json" },
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 404) return { status: "none" };
    if (!res.ok) return { status: "error" };
    const json = (await res.json()) as { tag_name?: unknown };
    const tag = typeof json.tag_name === "string" ? json.tag_name.trim() : "";
    return tag ? { status: "ok", tag } : { status: "none" };
  } catch {
    return { status: "error" };
  }
}

type UpdateStatus = "checking" | "current" | "newer" | "none" | "failed";
let updateCheck: { status: UpdateStatus } = { status: "checking" };
let updateLatest = "";

export function updateText(): string {
  switch (updateCheck.status) {
    case "checking": return "checking GitHub…";
    case "current": return `up to date (v${updateLatest || appVersion()})`;
    case "newer": return `NEW v${updateLatest} (you have v${appVersion()})`;
    case "none": return "no releases published yet";
    case "failed": return "check failed (offline?)";
  }
}

export function startUpdateCheck(): void {
  updateCheck = { status: "checking" };
  void fetchLatestRelease().then((result) => {
    if (result.status === "none") updateCheck = { status: "none" };
    else if (result.status === "error") updateCheck = { status: "failed" };
    else {
      updateLatest = result.tag.replace(/^v/, "");
      updateCheck = { status: isNewer(updateLatest, appVersion()) ? "newer" : "current" };
    }
    const about = state.menu?.groups.find((group) => group.name === "About");
    const field = about?.fields.find((candidate) => candidate.label === "Updates");
    if (field) field.value = updateText();
    if (state.menu) drawNow();
  });
}

export const manifest = {
  id: "updates",
  name: "Updates",
  version: "1.0.0",
  description: "GitHub release checks and the About panel update row.",
  builtIn: true,
  defaultEnabled: true,
} as const;

export function activate(ctx: PluginContext): void {
  ctx.registerHook("startup", () => {
    startUpdateCheck();
  });
  ctx.registerHook("menuOpen", () => {
    if (updateCheck.status === "failed") startUpdateCheck();
  });
  ctx.registerConfigField({
    group: "About",
    fields: () => [{
      key: "about",
      label: "Updates",
      value: updateText(),
      readonly: true,
      hint: "Latest release on GitHub, checked once at startup. 'no releases published yet' is a fact about the repo, not a connection problem.",
    }],
  });
}
