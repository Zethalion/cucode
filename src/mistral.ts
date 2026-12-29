/**
 * Text-channel tool-call parser for the Mistral 5 family (NemoChonk Ultra
 * and friends on the local Strata serve).
 *
 * Measured on session f0490756 (nemochonk-ultra-uncensored, 2026-12-22):
 * when the chat template does not translate function calls into provider
 * tool_calls, this checkpoint writes them into the visible text as
 *
 *   [TOOL_CALLS]name[ARGS]{"arg": "value"}
 *
 * blocks, sometimes followed by an explicit [/TOOL_CALLS] closer. cucode
 * treated the whole block as prose, executed nothing, and the session
 * stalled into "tool call format failed, retry" loops. This module scrapes
 * those blocks off either channel. It is deliberately separate from
 * src/dsml.ts, which stays reserved for the DS4 family's DeepSeek dialect:
 * every non-DS4 model keeps its streams untouched by the DSML machinery.
 */

export interface MistralToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface MistralParseResult {
  toolCalls: MistralToolCall[];
  text: string;
  tags: number;
}

const OPEN_PATTERN = /\[\s*TOOL_CALLS\s*\]/i;
const ARGS_PATTERN = /\[\s*ARGS\s*\]/i;
const CLOSE_PATTERN = /\[\s*\/\s*TOOL_CALLS\s*\]/i;

/** Index just past the matching "}" for the object starting at `start`, or -1. */
function scanJsonObject(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      if (inString) escape = true;
      continue;
    }
    if (inString) {
      if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * Parse and remove [TOOL_CALLS]name[ARGS]{json} blocks from model text.
 *
 * A call with truncated JSON (a stream cut mid-arguments) still surfaces
 * as a call carrying its raw draft: the executor reports the invalid JSON
 * to the model, which is a recoverable tool error - silently dropping the
 * block is what turned every such turn into a dead stop.
 */
const XML_OPEN_PATTERN = /<\s*tool_call\s*>/i;

type XmlCallResult =
  | { status: "complete" | "truncated"; name: string; args: string; end: number }
  | { status: "invalid" }
  | { status: "incomplete" };

/** Parse one XML-style call, including the duplicated opener seen in NemoChonk drafts. */
function parseXmlCall(text: string, final: boolean): XmlCallResult {
  const first = /^\s*<\s*tool_call\s*>/i.exec(text);
  if (!first) return { status: "invalid" };
  let pos = first[0].length;
  const consume = (pattern: RegExp): RegExpExecArray | null => {
    const match = pattern.exec(text.slice(pos));
    if (match) pos += match[0].length;
    return match;
  };

  // Some streams repeat <tool_call> before <function=name>. Treat the repeats
  // as part of the same call, not as nested calls.
  for (;;) {
    const saved = pos;
    consume(/^\s*/);
    const extra = /^<\s*tool_call\s*>/i.exec(text.slice(pos));
    if (!extra) {
      pos = saved;
      break;
    }
    pos += extra[0].length;
  }

  const fn = consume(/^\s*<\s*function\s*=\s*([A-Za-z0-9_.-]+)\s*>/i);
  if (!fn) {
    const next = XML_OPEN_PATTERN.exec(text.slice(pos));
    return !final && (!next || next.index === undefined) ? { status: "incomplete" } : { status: "invalid" };
  }
  const name = fn[1];
  if (!consume(/^\s*<\s*arguments\s*>/i)) {
    const next = XML_OPEN_PATTERN.exec(text.slice(pos));
    return !final && (!next || next.index === undefined) ? { status: "incomplete" } : { status: "invalid" };
  }

  const close = /<\s*\/\s*arguments\s*>/i.exec(text.slice(pos));
  if (!close) {
    if (!final) {
      // Recover a truncated call when the next call has already arrived.
      const next = /<\s*tool_call\s*>/i.exec(text.slice(pos));
      if (next && next.index !== undefined) {
        const end = pos + next.index;
        return { status: "truncated", name, args: text.slice(pos, end).trim(), end };
      }
      return { status: "incomplete" };
    }
    return { status: "truncated", name, args: text.slice(pos).trim(), end: text.length };
  }

  const args = text.slice(pos, pos + close.index).trim();
  pos += close.index + close[0].length;
  if (!consume(/^\s*<\/\s*function\s*>/i)) {
    return final ? { status: "truncated", name, args, end: text.length } : { status: "incomplete" };
  }
  if (!consume(/^\s*<\/\s*tool_call\s*>/i)) {
    return final ? { status: "truncated", name, args, end: text.length } : { status: "incomplete" };
  }

  // Accept an extra closing wrapper as well; it is harmless for the duplicated
  // opener form and keeps the following call independent.
  for (;;) {
    const saved = pos;
    consume(/^\s*/);
    const extra = /^<\s*\/\s*tool_call\s*>/i.exec(text.slice(pos));
    if (!extra) {
      pos = saved;
      break;
    }
    pos += extra[0].length;
  }
  return { status: "complete", name, args, end: pos };
}

/** A suffix that could still become an XML opener in the next chunk. */
function xmlOpenHoldFrom(text: string): number {
  const marker = "<tool_call>";
  for (let len = Math.min(text.length, marker.length); len > 0; len -= 1) {
    const suffix = text.slice(text.length - len);
    if (suffix[0] === "<" && marker.startsWith(suffix.toLowerCase())) return text.length - len;
  }
  return text.length;
}

/** Convert complete XML calls to the bracket dialect used by the existing parser. */
function normalizeXmlToolCalls(input: string, final: boolean): { text: string; pending: string } {
  let output = "";
  let rest = input;
  for (let guard = 0; guard < 64; guard += 1) {
    const open = XML_OPEN_PATTERN.exec(rest);
    if (!open || open.index === undefined) {
      if (final) {
        output += rest;
        rest = "";
      } else {
        const hold = xmlOpenHoldFrom(rest);
        output += rest.slice(0, hold);
        rest = rest.slice(hold);
      }
      break;
    }
    const start = open.index;
    output += rest.slice(0, start);
    const parsed = parseXmlCall(rest.slice(start), final);
    if (parsed.status === "incomplete") {
      rest = rest.slice(start);
      break;
    }
    if (parsed.status === "invalid") {
      output += rest.slice(start, start + open[0].length);
      rest = rest.slice(start + open[0].length);
      continue;
    }
    output += `[TOOL_CALLS]${parsed.name}[ARGS]${parsed.args}`;
    if (parsed.status === "complete") output += "[/TOOL_CALLS]";
    rest = rest.slice(start + parsed.end);
  }
  return { text: output, pending: rest };
}

export function extractMistralToolCalls(input: string): MistralParseResult {
  const normalized = normalizeXmlToolCalls(input, true);
  input = normalized.text + normalized.pending;
  const toolCalls: MistralToolCall[] = [];
  let text = input;
  let tags = 0;
  let search = 0;
  let guard = 0;
  while (guard++ < 64) {
    const rest = text.slice(search);
    const open = OPEN_PATTERN.exec(rest);
    if (!open || open.index === undefined) break;
    const openStart = search + open.index;
    const afterOpen = rest.slice(open.index + open[0].length);
    const nameMatch = afterOpen.match(/^\s*([A-Za-z0-9_.-]+)\s*/);
    const argsMatch = nameMatch ? ARGS_PATTERN.exec(afterOpen.slice(nameMatch[0].length)) : null;
    if (!nameMatch || !argsMatch || argsMatch.index === undefined) {
      // Prose that merely mentions the marker: keep it, keep scanning.
      search = openStart + open[0].length;
      continue;
    }
    const name = nameMatch[1];
    const argsStart = openStart + open[0].length + nameMatch[0].length + argsMatch[0].length;
    const body = text.slice(argsStart);
    const leading = body.match(/^\s*/)?.[0] ?? "";
    let blockEnd: number;
    let args: string;
    if (body[leading.length] === "{") {
      const closed = scanJsonObject(body, leading.length);
      if (closed >= 0) {
        args = body.slice(leading.length, closed);
        blockEnd = closed;
      } else {
        // Truncated JSON: keep the draft up to a closer or a line break.
        const stops = [body.search(CLOSE_PATTERN), body.indexOf("\n")].filter((n) => n >= 0);
        const cut = stops.length ? Math.min(...stops) : -1;
        args = (cut >= 0 ? body.slice(leading.length, cut) : body.slice(leading.length)).trimEnd();
        blockEnd = cut >= 0 ? cut : body.length;
      }
    } else {
      // A malformed/non-JSON draft ends at the next block, an explicit
      // closer, or a line break. Otherwise it would swallow later valid
      // calls and leave the executor with one large invalid argument string.
      const nextOpen = OPEN_PATTERN.exec(body);
      const stops = [
        body.search(CLOSE_PATTERN),
        body.indexOf("\n"),
        nextOpen ? nextOpen.index : -1,
      ].filter((n) => n >= 0);
      const cut = stops.length ? Math.min(...stops) : -1;
      const end = cut >= 0 ? cut : body.length;
      args = body.slice(leading.length, end).trim();
      blockEnd = end;
    }
    // Consume an explicit closer when one follows the arguments.
    const closer = body.slice(blockEnd).match(/^\s*\[\s*\/\s*TOOL_CALLS\s*\]/i);
    if (closer) blockEnd += closer[0].length;
    // The block occupies its own line: take the trailing newline with it.
    const nl = /^\r?\n/.exec(body.slice(blockEnd));
    if (nl) blockEnd += nl[0].length;
    // Canonicalize valid JSON so a text-channel call dedupes against the
    // same call arriving natively; a truncated draft stays raw so the
    // executor reports the bad arguments instead of running empty ones.
    let canonical = args;
    try {
      const parsed = JSON.parse(args);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        canonical = JSON.stringify(parsed);
      }
    } catch {
      // keep raw draft
    }
    toolCalls.push({ id: `mistral_call_${toolCalls.length}`, name, arguments: canonical });
    tags += 1;
    text = text.slice(0, openStart) + text.slice(argsStart + blockEnd);
    search = openStart;
  }
  return { toolCalls, text, tags };
}

/**
 * Incremental sibling of extractMistralToolCalls: while a stream is in
 * flight, hide the block being written so it never reaches the transcript
 * (and never confuses the leaked-thinking router), and hand the swallowed
 * text to the caller for token accounting, exactly like DSMLStreamFilter.
 */
class BracketMistralStreamFilter {
  private pending = "";
  private emitted = "";
  private tags = 0;
  private mode: "text" | "name" | "args" = "text";
  // The block text swallowed so far (markers, name, argument characters).
  private block = "";
  private jsonStarted = false;
  private depth = 0;
  private inString = false;
  private escape = false;
  /** The tool-call text the last feed() swallowed, for token accounting. */
  public lastSwallowed = "";

  private emit(chunk: string): string {
    this.emitted += chunk;
    return chunk;
  }

  /** Suffix index from which `text` could still grow into "[TOOL_CALLS]". */
  private openHoldFrom(text: string): number {
    const marker = "[TOOL_CALLS]";
    const max = Math.min(text.length, marker.length);
    for (let len = max; len > 0; len -= 1) {
      const suffix = text.slice(text.length - len);
      if (suffix[0] !== "[") continue;
      if (marker.startsWith(suffix.toUpperCase())) return text.length - len;
    }
    return text.length;
  }

  /** True while the name-mode buffer could still grow into "name [ARGS]". */
  private argsHoldFrom(text: string): boolean {
    if (text.length > 64) return false;
    return /^[A-Za-z0-9_.-]*\s*(\[\s*A?R?G?S?\]?)?$/i.test(text);
  }

  private finishBlock(end: number): void {
    const swallow = this.block + this.pending.slice(0, end);
    this.pending = this.pending.slice(end);
    // An explicit [/TOOL_CALLS] closer rides along with the block.
    const closer = /^\s*\[\s*\/\s*TOOL_CALLS\s*\]/i.exec(this.pending);
    if (closer) {
      this.pending = this.pending.slice(closer[0].length);
      this.lastSwallowed += swallow + closer[0];
    } else {
      this.lastSwallowed += swallow;
    }
    // The block occupies its own line: take the trailing newline with it.
    const nl = /^\r?\n/.exec(this.pending);
    if (nl) {
      this.pending = this.pending.slice(nl[0].length);
      this.lastSwallowed += nl[0];
    }
    this.tags += 1;
    this.block = "";
    this.mode = "text";
    this.jsonStarted = false;
    this.depth = 0;
    this.inString = false;
    this.escape = false;
  }

  feed(chunk: string): string {
    this.lastSwallowed = "";
    if (!chunk) return "";
    this.pending += chunk;
    let out = "";
    let guard = 0;
    while (guard++ < 256) {
      if (this.mode === "text") {
        const m = OPEN_PATTERN.exec(this.pending);
        if (!m || m.index === undefined) {
          // Settle everything except a trailing fragment that could still
          // grow into an opener; that fragment waits for the next chunk.
          const hold = this.openHoldFrom(this.pending);
          out += this.emit(this.pending.slice(0, hold));
          this.pending = this.pending.slice(hold);
          break;
        }
        out += this.emit(this.pending.slice(0, m.index));
        this.block = m[0];
        this.pending = this.pending.slice(m.index + m[0].length);
        this.mode = "name";
        continue;
      }

      if (this.mode === "name") {
        const m = ARGS_PATTERN.exec(this.pending);
        if (m && m.index !== undefined) {
          if (/\n/.test(this.pending.slice(0, m.index))) {
            // A line break before [ARGS]: the marker was prose, not a call.
            out += this.emit(this.block + this.pending);
            this.block = "";
            this.pending = "";
            this.mode = "text";
            break;
          }
          this.block += this.pending.slice(0, m.index + m[0].length);
          this.pending = this.pending.slice(m.index + m[0].length);
          this.mode = "args";
          continue;
        }
        if (/\n/.test(this.pending) || !this.argsHoldFrom(this.pending)) {
          // Not shaped like a call: the marker was prose.
          out += this.emit(this.block + this.pending);
          this.block = "";
          this.pending = "";
          this.mode = "text";
          break;
        }
        // Still could grow into "name[ARGS]": hold everything.
        this.block += this.pending;
        this.pending = "";
        break;
      }

      // mode === "args"
      let i = 0;
      if (!this.jsonStarted) {
        while (i < this.pending.length && /\s/.test(this.pending[i])) i += 1;
        if (i === this.pending.length) {
          this.block += this.pending;
          this.pending = "";
          break;
        }
        if (this.pending[i] === "{") {
          this.jsonStarted = true;
        } else {
          // Non-JSON body: run to the next block, an explicit closer, or a line break.
          const rest = this.pending.slice(i);
          const closeMatch = CLOSE_PATTERN.exec(rest);
          const openMatch = OPEN_PATTERN.exec(rest);
          const nl = this.pending.indexOf("\n", i);
          let boundary = -1;
          let end = -1;
          if (closeMatch && closeMatch.index !== undefined) {
            boundary = i + closeMatch.index;
            end = boundary + closeMatch[0].length;
          }
          if (openMatch && openMatch.index !== undefined) {
            const at = i + openMatch.index;
            if (boundary < 0 || at < boundary) {
              boundary = at;
              end = at;
            }
          }
          if (nl >= 0 && (boundary < 0 || nl < boundary)) {
            boundary = nl;
            end = nl;
          }
          if (boundary >= 0) {
            this.finishBlock(end);
            continue;
          }
          this.block += this.pending;
          this.pending = "";
          break;
        }
      }
      let completed = -1;
      for (; i < this.pending.length; i += 1) {
        const ch = this.pending[i];
        if (this.escape) {
          this.escape = false;
          continue;
        }
        if (ch === "\\") {
          if (this.inString) this.escape = true;
          continue;
        }
        if (this.inString) {
          if (ch === '"') this.inString = false;
          continue;
        }
        if (ch === '"') {
          this.inString = true;
          continue;
        }
        if (ch === "{") this.depth += 1;
        else if (ch === "}") {
          this.depth -= 1;
          if (this.depth === 0) {
            completed = i + 1;
            i += 1;
            break;
          }
        }
      }
      if (completed >= 0) {
        this.finishBlock(completed);
        continue;
      }
      // Mid-JSON: swallow what arrived, keep the scan state for next chunk.
      this.block += this.pending;
      this.pending = "";
      break;
    }
    return out;
  }

  flush(): { text: string; tags: number } {
    if (this.mode !== "text") {
      // A block that never closed: its drafted tail stays swallowed.
      this.lastSwallowed += this.block + this.pending;
      this.tags += 1;
      this.block = "";
      this.pending = "";
      this.mode = "text";
      this.jsonStarted = false;
    }
    return { text: this.emitted, tags: this.tags };
  }
}

/** Accept both NemoChonk spellings without changing the bracket parser's API. */
export class MistralStreamFilter {
  private xmlPending = "";
  private bracket = new BracketMistralStreamFilter();
  public lastSwallowed = "";

  feed(chunk: string): string {
    this.lastSwallowed = "";
    if (!chunk) return "";
    this.xmlPending += chunk;
    const normalized = normalizeXmlToolCalls(this.xmlPending, false);
    this.xmlPending = normalized.pending;
    if (!normalized.text) return "";
    const out = this.bracket.feed(normalized.text);
    this.lastSwallowed = this.bracket.lastSwallowed;
    return out;
  }

  flush(): { text: string; tags: number } {
    const normalized = normalizeXmlToolCalls(this.xmlPending, true);
    this.xmlPending = "";
    if (normalized.text) this.bracket.feed(normalized.text);
    return this.bracket.flush();
  }
}
