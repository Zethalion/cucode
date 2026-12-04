import { readdirSync } from "node:fs";
import { join } from "node:path";

const IGNORED_DIRS = new Set([".git", "node_modules", ".cucode"]);

/**
 * Collect workspace files as relative paths. This is cached by the caller and
 * used to build the @ file-match popup.
 */
export function collectWorkspaceFiles(cwd: string, limit = 4_000): string[] {
  const files: string[] = [];

  function walk(abs: string, rel: string): void {
    if (files.length >= limit) return;

    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (files.length >= limit) return;

      const relPath = rel ? `${rel}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(join(abs, entry.name), relPath);
      } else if (entry.isFile()) {
        files.push(relPath);
      }
    }
  }

  walk(cwd, "");
  return files.sort((a, b) => a.localeCompare(b));
}

/**
 * Match a partially typed path. When the query has no slash, match against
 * file basenames at any depth; when it has a slash, match from the path start.
 */
export function matchWorkspaceFiles(
  query: string,
  files: string[],
  limit = 10,
): string[] {
  let q = query.trim().replace(/\\/g, "/");
  if (q.startsWith('"') || q.startsWith("'")) q = q.slice(1);
  if (q.endsWith('"') || q.endsWith("'")) q = q.slice(0, -1);
  q = q.replace(/^\.\//, "");
  q = q.toLowerCase();

  if (!q) return files.slice(0, limit);

  const hasSlash = q.includes("/");
  const matches = files.filter((file) => {
    const lower = file.toLowerCase();
    if (hasSlash) return lower.startsWith(q);
    const basename = lower.slice(lower.lastIndexOf("/") + 1);
    return basename.startsWith(q) || lower.startsWith(q);
  });

  return matches.slice(0, limit);
}
