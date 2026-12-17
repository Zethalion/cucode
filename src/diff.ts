/**
 * Line diff for file-edit results. Deliberately dependency-free (no config,
 * no memory): tools.ts embeds the serialized block in write/edit results,
 * main.ts splits it back out, and ui.ts renders it merged or side-by-side
 * per config.diffMode.
 */

/**
 * One line of a file diff. The tool output carries diffs in this compact
 * shape (see DIFF_MARKER); the UI re-renders them merged or side-by-side,
 * numbering every row with its 1-based position in each file version
 * (o = old, n = new; a skip records the first hidden line and, when known,
 * how many lines it swallowed), while the model keeps receiving the
 * unified text.
 */
export interface DiffRow {
  kind: "ctx" | "del" | "add" | "skip";
  text: string;
  /** 1-based line number in the pre-edit file (set on ctx and del rows). */
  o?: number;
  /** 1-based line number in the post-edit file (set on ctx and add rows). */
  n?: number;
  /** How many unchanged lines a skip row swallowed. */
  count?: number;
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
    else if (dropped.length) {
      // The skip inherits the first hidden line's numbering (ctx lines match
      // on both sides, so o/n advance together across it).
      out.push({
        kind: "skip",
        text: "",
        o: dropped[0].o,
        n: dropped[0].n,
        count: dropped.length,
      });
    }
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
 * Every row carries its 1-based line number(s) in old/new.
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
  for (let i = 0; i < head; i += 1) ops.push({ kind: "ctx", text: a[i], o: i + 1, n: i + 1 });

  if (midA.length * midB.length > DIFF_LCS_CELLS) {
    // Too big for the quadratic table: show it as one wholesale replacement.
    midA.forEach((line, idx) => ops.push({ kind: "del", text: line, o: head + idx + 1 }));
    midB.forEach((line, idx) => ops.push({ kind: "add", text: line, n: head + idx + 1 }));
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
        ops.push({ kind: "ctx", text: midA[i], o: head + i + 1, n: head + j + 1 });
        i += 1;
        j += 1;
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
        ops.push({ kind: "del", text: midA[i], o: head + i + 1 });
        i += 1;
      } else {
        ops.push({ kind: "add", text: midB[j], n: head + j + 1 });
        j += 1;
      }
    }
    while (i < n) {
      ops.push({ kind: "del", text: midA[i], o: head + i + 1 });
      i += 1;
    }
    while (j < m) {
      ops.push({ kind: "add", text: midB[j], n: head + j + 1 });
      j += 1;
    }
  }
  // The matching tails line up one-for-one; the new-file number shifts by
  // however many lines the edit added or removed.
  const shift = b.length - a.length;
  for (let i = a.length - tail; i < a.length; i += 1) {
    ops.push({ kind: "ctx", text: a[i], o: i + 1, n: i + shift + 1 });
  }

  return collapseContext(ops);
}

/** Structural marker between a write/edit summary and its diff block. */
export const DIFF_MARKER = "\ndiff:\n";

/**
 * One row on the wire: "<old>\\t<new>\\t<sign><text>" (0 = no line on that
 * side; a "~" skip appends "\\t<count>" when the swallowed span is known).
 * Leading numbers before the sign keep parsing unambiguous: legacy blocks
 * (pre-numbering) start with the sign itself and fall back to the old path.
 */
function serializeRow(r: DiffRow): string {
  const sign = r.kind === "ctx" ? " " : r.kind === "del" ? "-" : r.kind === "add" ? "+" : "~";
  const tail = r.count ? `\t${r.count}` : "";
  return `${r.o ?? 0}\t${r.n ?? 0}\t${sign}${r.text}${tail}`;
}

/** The diff block appended to a write/edit result ("" when nothing changed). */
export function diffBlock(oldText: string, newText: string): string {
  const rows = diffLines(oldText, newText);
  if (!rows.some((r) => r.kind === "del" || r.kind === "add")) return "";
  const capped: DiffRow[] =
    rows.length > DIFF_MAX_ROWS
      ? [
          ...rows.slice(0, DIFF_MAX_ROWS),
          {
            kind: "skip",
            text: "",
            o: rows[DIFF_MAX_ROWS].o,
            n: rows[DIFF_MAX_ROWS].n,
            count: rows.length - DIFF_MAX_ROWS,
          },
        ]
      : rows;
  let body = capped.map(serializeRow).join("\n");
  if (body.length > DIFF_MAX_CHARS) {
    body = `${body.slice(0, DIFF_MAX_CHARS).split("\n").slice(0, -1).join("\n")}\n${serializeRow({ kind: "skip", text: "" })}`;
  }
  return `${DIFF_MARKER}${body}`;
}

/** Split a write/edit result back into summary + diff rows; null if no block. */
export function splitDiffBlock(output: string): { head: string; rows: DiffRow[] } | null {
  const at = output.indexOf(DIFF_MARKER);
  if (at < 0) return null;
  const rows: DiffRow[] = [];
  for (const raw of output.slice(at + DIFF_MARKER.length).split("\n")) {
    // CRLF files leave a trailing \r on every serialized row; it is line
    // noise, not content, so both parsers drop it before matching.
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    const m = /^(\d+)\t(\d+)\t([ +~-])([\s\S]*)$/.exec(line);
    if (m) {
      const o = m[1] === "0" ? undefined : Number(m[1]);
      const n = m[2] === "0" ? undefined : Number(m[2]);
      const mark = m[3];
      const text = m[4];
      if (mark === " ") rows.push({ kind: "ctx", text, o, n });
      else if (mark === "-") rows.push({ kind: "del", text, o });
      else if (mark === "+") rows.push({ kind: "add", text, n });
      else {
        const span = /\t(\d+)$/.exec(text);
        rows.push({
          kind: "skip",
          text: "",
          o,
          n,
          count: span ? Number(span[1]) : undefined,
        });
      }
      continue;
    }
    if (line === "") continue; // trailing separator on a block cut at budget
    // Legacy pre-numbering block: sign in column 0, text right after it.
    const mark = line[0];
    if (mark === " ") rows.push({ kind: "ctx", text: line.slice(1) });
    else if (mark === "-") rows.push({ kind: "del", text: line.slice(1) });
    else if (mark === "+") rows.push({ kind: "add", text: line.slice(1) });
    else if (mark === "~") rows.push({ kind: "skip", text: "" });
    else return null; // not our block after all
  }
  return rows.length ? { head: output.slice(0, at), rows } : null;
}
