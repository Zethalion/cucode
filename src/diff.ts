/**
 * Line diff for file-edit results. Deliberately dependency-free (no config,
 * no memory): tools.ts embeds the serialized block in write/edit results,
 * main.ts splits it back out, and ui.ts renders it merged or side-by-side
 * per config.diffMode.
 */

/**
 * One line of a file diff. The tool output carries diffs in this compact
 * shape (see DIFF_MARKER); the UI re-renders them merged or side-by-side,
 * while the model keeps receiving the unified text.
 */
export interface DiffRow {
  kind: "ctx" | "del" | "add" | "skip";
  text: string;
}

const DIFF_CONTEXT = 3; // unchanged lines kept around each change block
const DIFF_MAX_ROWS = 80; // screen + token budget for one edit's diff
const DIFF_MAX_CHARS = 4_000; // hard cap on the serialized block
const DIFF_LCS_CELLS = 2_000_000; // bigger middles fall back to whole-block replace

/** Collapse long unchanged runs to a single "skip" row, keeping context. */
function collapseContext(ops: DiffRow[]): DiffRow[] {
  const keep = new Array<boolean>(ops.length).fill(false);
  ops.forEach((op, idx) => {
    if (op.kind === "ctx") return;
    for (let k = Math.max(0, idx - DIFF_CONTEXT); k <= Math.min(ops.length - 1, idx + DIFF_CONTEXT); k += 1) {
      keep[k] = true;
    }
  });
  const out: DiffRow[] = [];
  const dropped: DiffRow[] = [];
  const flush = () => {
    // Collapsing one lone line into a marker is noise; keep it as context.
    if (dropped.length === 1) out.push(dropped[0]);
    else if (dropped.length) out.push({ kind: "skip", text: "" });
    dropped.length = 0;
  };
  for (let idx = 0; idx < ops.length; idx += 1) {
    if (keep[idx]) {
      flush();
      out.push(ops[idx]);
    } else if (ops[idx].kind === "ctx") {
      dropped.push(ops[idx]);
    }
  }
  flush();
  return out;
}

/**
 * Line diff between two versions of a file: common prefix/suffix trimmed,
 * LCS over the changed middle, unchanged runs beyond DIFF_CONTEXT collapsed.
 */
export function diffLines(oldText: string, newText: string): DiffRow[] {
  const a = oldText === "" ? [] : oldText.split("\n");
  const b = newText === "" ? [] : newText.split("\n");
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) {
    tail += 1;
  }
  const midA = a.slice(head, a.length - tail);
  const midB = b.slice(head, b.length - tail);

  const ops: DiffRow[] = [];
  for (let i = 0; i < head; i += 1) ops.push({ kind: "ctx", text: a[i] });

  if (midA.length * midB.length > DIFF_LCS_CELLS) {
    // Too big for the quadratic table: show it as one wholesale replacement.
    for (const line of midA) ops.push({ kind: "del", text: line });
    for (const line of midB) ops.push({ kind: "add", text: line });
  } else {
    const n = midA.length;
    const m = midB.length;
    // lcs[i][j] = longest common subsequence length of midA[i..] and midB[j..].
    const lcs: Uint16Array[] = [];
    for (let i = n; i >= 0; i -= 1) lcs[i] = new Uint16Array(m + 1);
    for (let i = n - 1; i >= 0; i -= 1) {
      for (let j = m - 1; j >= 0; j -= 1) {
        lcs[i][j] =
          midA[i] === midB[j]
            ? lcs[i + 1][j + 1] + 1
            : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push({ kind: "ctx", text: midA[i] });
        i += 1;
        j += 1;
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
        ops.push({ kind: "del", text: midA[i] });
        i += 1;
      } else {
        ops.push({ kind: "add", text: midB[j] });
        j += 1;
      }
    }
    while (i < n) {
      ops.push({ kind: "del", text: midA[i] });
      i += 1;
    }
    while (j < m) {
      ops.push({ kind: "add", text: midB[j] });
      j += 1;
    }
  }
  for (let i = a.length - tail; i < a.length; i += 1) ops.push({ kind: "ctx", text: a[i] });

  return collapseContext(ops);
}

/** Structural marker between a write/edit summary and its diff block. */
export const DIFF_MARKER = "\ndiff:\n";

/** The diff block appended to a write/edit result ("" when nothing changed). */
export function diffBlock(oldText: string, newText: string): string {
  const rows = diffLines(oldText, newText);
  if (!rows.some((r) => r.kind === "del" || r.kind === "add")) return "";
  const capped =
    rows.length > DIFF_MAX_ROWS
      ? [...rows.slice(0, DIFF_MAX_ROWS), { kind: "skip" as const, text: "" }]
      : rows;
  let body = capped
    .map((r) => (r.kind === "ctx" ? " " : r.kind === "del" ? "-" : r.kind === "add" ? "+" : "~") + r.text)
    .join("\n");
  if (body.length > DIFF_MAX_CHARS) {
    body = `${body.slice(0, DIFF_MAX_CHARS).split("\n").slice(0, -1).join("\n")}\n~`;
  }
  return `${DIFF_MARKER}${body}`;
}

/** Split a write/edit result back into summary + diff rows; null if no block. */
export function splitDiffBlock(output: string): { head: string; rows: DiffRow[] } | null {
  const at = output.indexOf(DIFF_MARKER);
  if (at < 0) return null;
  const rows: DiffRow[] = [];
  for (const line of output.slice(at + DIFF_MARKER.length).split("\n")) {
    const mark = line[0];
    if (mark === " ") rows.push({ kind: "ctx", text: line.slice(1) });
    else if (mark === "-") rows.push({ kind: "del", text: line.slice(1) });
    else if (mark === "+") rows.push({ kind: "add", text: line.slice(1) });
    else if (mark === "~") rows.push({ kind: "skip", text: "" });
    else return null; // not our block after all
  }
  return rows.length ? { head: output.slice(0, at), rows } : null;
}
