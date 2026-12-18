const DSML_TAG_PATTERN = /<\s*\/?\s*[|｜]\s*DSML\s*[|｜]\s*[^>]*>/gi;

const INVOKE_BLOCK_PATTERN =
  /<\s*[|｜]\s*DSML\s*[|｜]\s*invoke\b([^>]*)>([\s\S]*?)<\s*\/\s*[|｜]\s*DSML\s*[|｜]\s*invoke\s*>/gi;

const PARAMETER_BLOCK_PATTERN =
  /<\s*[|｜]\s*DSML\s*[|｜]\s*parameter\b([^>]*)>([\s\S]*?)<\s*\/\s*[|｜]\s*DSML\s*[|｜]\s*parameter\s*>/gi;

// DeepSeek's native tool-call markup: <tool_call> blocks with
// <function=name> / <parameter=name> children. The model also DRAFTS these
// inside its reasoning, where they are pure noise: whole blocks (including
// the drafted argument values) and orphan tags from truncated drafts are
// stripped before the text reaches the screen or the stored entry.
const TOOL_CALL_BLOCK_PATTERN =
  /<\s*tool_call\s*>[\s\S]*?<\s*\/\s*tool_call\s*>/gi;

const TOOL_CALL_TAG_PATTERN =
  /<\s*(?:\/?tool_call|\/(?:function|parameter)|function=[^>]*|parameter=[^>]*)\s*>/gi;

export interface DSMLResult {
  text: string;
  tags: number;
  detected: boolean;
}

export interface DSMLToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface DSMLParseResult {
  toolCalls: DSMLToolCall[];
  text: string;
  tags: number;
}

function attribute(attrs: string, name: string): string | undefined {
  const match = attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i"));
  return match?.[1];
}

/**
 * Detect and remove leaked DeepSeek DSML tag fragments.
 *
 * Handles variants such as:
 *   <|DSML|>
 *   < | DSML | >
 *   <|DSML|function_calls>
 *   </|DSML|invoke>
 *   <｜DSML｜>
 */
export function stripDSML(input: string): DSMLResult {
  let tags = 0;
  const dropped = input.replace(TOOL_CALL_BLOCK_PATTERN, () => {
    tags += 1;
    return "";
  });
  const text = dropped
    .replace(DSML_TAG_PATTERN, () => {
      tags += 1;
      return "";
    })
    .replace(TOOL_CALL_TAG_PATTERN, () => {
      tags += 1;
      return "";
    });

  return { text, tags, detected: tags > 0 };
}

export function hasDSML(input: string): boolean {
  DSML_TAG_PATTERN.lastIndex = 0;
  return DSML_TAG_PATTERN.test(input);
}

/**
 * Remove whole tool-call draft blocks: an opening tool_call tag through
 * its matching close, whatever children (function=, parameter=) the
 * dialect spells inside. Only complete, closed blocks are touched - an
 * unclosed draft might be the tail of a real stream, and unlike the
 * streaming filter this pass can never swallow what follows. Garbled
 * closers do not match, so their blocks stay put; that spelling belongs
 * to engines whose wire filter is deliberately off.
 */
export function stripToolCallBlocks(input: string): { text: string; blocks: number } {
  let blocks = 0;
  const text = input.replace(TOOL_CALL_BLOCK_PATTERN, () => {
    blocks += 1;
    return "";
  });
  return { text, blocks };
}

/**
 * Parse and remove DSML invoke blocks from model content.
 *
 * This handles blocks shaped like:
 *   <|DSML|function_calls>
 *   <|DSML|invoke name="read_file">
 *   <|DSML|parameter name="path" string="true">src/main.ts</|DSML|parameter>
 *   </|DSML|invoke>
 *   </|DSML|function_calls>
 */
export function extractDSMLToolCalls(input: string): DSMLParseResult {
  const tags = stripDSML(input).tags;
  const toolCalls: DSMLToolCall[] = [];
  let text = input;

  INVOKE_BLOCK_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = INVOKE_BLOCK_PATTERN.exec(text)) !== null) {
    const attrs = match[1];
    const inner = match[2];
    const name = attribute(attrs, "name");

    const args: Record<string, unknown> = {};
    PARAMETER_BLOCK_PATTERN.lastIndex = 0;
    let parameterMatch: RegExpExecArray | null;
    while ((parameterMatch = PARAMETER_BLOCK_PATTERN.exec(inner)) !== null) {
      const parameterName = attribute(parameterMatch[1], "name");
      if (!parameterName) continue;
      const rawValue = parameterMatch[2].trim();
      // The template types each parameter with string="true|false": false
      // means the body is JSON (numbers, booleans, arrays, objects), so
      // parse it instead of keeping it a string; absent or true keeps the
      // raw text.
      const asString = (attribute(parameterMatch[1], "string") ?? "true").toLowerCase() !== "false";
      if (!asString) {
        try {
          args[parameterName] = JSON.parse(rawValue);
          continue;
        } catch {
          // Not valid JSON after all: keep the raw text.
        }
      }
      args[parameterName] = rawValue;
    }

    // Some providers put plain JSON inside the invoke block.
    if (!Object.keys(args).length) {
      const rawInner = inner.trim();
      if (rawInner) {
        try {
          const parsed = JSON.parse(rawInner);
          if (parsed && typeof parsed === "object") {
            for (const [key, value] of Object.entries(parsed)) {
              args[key] = value;
            }
          }
        } catch {
          // ignore; not JSON
        }
      }
    }

    if (name) {
      toolCalls.push({
        id: `dsml_call_${toolCalls.length}`,
        name,
        arguments: JSON.stringify(args),
      });
    }

    text = text.slice(0, match.index) + text.slice(match.index + match[0].length);
    INVOKE_BLOCK_PATTERN.lastIndex = 0;
  }

  const cleaned = stripDSML(text);
  return { toolCalls, text: cleaned.text, tags };
}

/**
 * Incremental streaming filter. Keeps an incomplete trailing tag in a small
 * buffer so tags split across SSE chunks do not leak into the transcript.
 */
export class DSMLStreamFilter {
  private pending = "";
  private emitted = "";
  private tags = 0;
  // True while inside a <tool_call> block whose closer has not arrived: the
  // model is drafting a tool call, and its argument values must not be
  // emitted ahead of the closing tag.
  private inCall = false;
  // True while inside a V4.1 template DSML `calls` wrapper (spelled with
  // a space: "<｜DSML｜ calls>"): the invoke blocks and their
  // argument values are swallowed whole, like  drafts, so a
  // tool call the model writes into its content never leaks to screen.
  private inDsml = false;
  // The tool-call text the last feed() swallowed (drafted arguments, whole
  // blocks, the opening tag). The caller counts it as generated tokens: the
  // model really did produce it, and without it the live tok/s and ctx
  // readouts sit frozen for the whole tool-call stretch of the stream.
  public lastSwallowed = "";

  // The scraping is calibrated for DeepSeek-family markup. Engines that
  // translate tool calls natively (profile "dsml": false) serve their own
  // dialects instead - closers like <tool_call|> the scans below cannot
  // terminate - so for those models every chunk must pass through untouched.
  constructor(private enabled = true) {}

  private clean(value: string): string {
    const result = stripDSML(value);
    this.tags += result.tags;
    this.emitted += result.text;
    return result.text;
  }

  feed(chunk: string): string {
    this.lastSwallowed = "";
    if (!this.enabled) {
      this.emitted += chunk;
      return chunk;
    }
    this.pending += chunk;
    let text = this.pending;

    if (this.inCall) {
      const close = /<\s*\/\s*tool_call\s*>/i.exec(text);
      if (!close) {
        // Still drafting: swallow, keeping only a possible split closer.
        const lt = text.lastIndexOf("<");
        this.pending = lt >= 0 && !text.slice(lt).includes(">") ? text.slice(lt) : "";
        this.lastSwallowed = text.slice(0, text.length - this.pending.length);
        return "";
      }
      this.lastSwallowed = text.slice(0, close.index + close[0].length);
      text = text.slice(close.index + close[0].length);
      this.inCall = false;
      this.tags += 1;
    }

    if (this.inDsml) {
      const close = /<\s*\/\s*[|｜]\s*DSML\s*[|｜]\s*calls\s*>/i.exec(text);
      if (!close) {
        // Still inside the block: swallow, keeping a possible split closer.
        const lt = text.lastIndexOf("<");
        this.pending = lt >= 0 && !text.slice(lt).includes(">") ? text.slice(lt) : "";
        this.lastSwallowed = text.slice(0, text.length - this.pending.length);
        return "";
      }
      this.lastSwallowed = text.slice(0, close.index + close[0].length);
      text = text.slice(close.index + close[0].length);
      this.inDsml = false;
      this.tags += 1;
    }

    // Drop complete blocks (there may be several in one chunk).
    let guard = 0;
    while (guard++ < 64) {
      const block = /<\s*tool_call\s*>[\s\S]*?<\s*\/\s*tool_call\s*>/i.exec(text);
      if (!block) break;
      text = text.slice(0, block.index) + text.slice(block.index + block[0].length);
      this.lastSwallowed += block[0];
      this.tags += 1;
    }
    guard = 0;
    while (guard++ < 64) {
      const block =
        /<\s*[|｜]\s*DSML\s*[|｜]\s*calls\b[^>]*>[\s\S]*?<\s*\/\s*[|｜]\s*DSML\s*[|｜]\s*calls\s*>/i.exec(text);
      if (!block) break;
      text = text.slice(0, block.index) + text.slice(block.index + block[0].length);
      this.lastSwallowed += block[0];
      this.tags += 1;
    }

    // An unclosed opener: emit what precedes it, swallow the rest.
    const open = /<\s*tool_call\s*>/i.exec(text);
    if (open) {
      const before = text.slice(0, open.index);
      this.lastSwallowed += text.slice(open.index);
      this.pending = "";
      this.inCall = true;
      return this.clean(before);
    }
    const dsmlOpen = /<\s*[|｜]\s*DSML\s*[|｜]\s*calls\b[^>]*>/i.exec(text);
    if (dsmlOpen) {
      const before = text.slice(0, dsmlOpen.index);
      this.lastSwallowed += text.slice(dsmlOpen.index);
      this.pending = "";
      this.inDsml = true;
      return this.clean(before);
    }

    // A trailing "<...>"-less fragment may be an incomplete DSML tag.
    const lastOpen = text.lastIndexOf("<");
    if (lastOpen >= 0 && !text.slice(lastOpen).includes(">")) {
      const output = text.slice(0, lastOpen);
      this.pending = text.slice(lastOpen);
      return this.clean(output);
    }

    this.pending = "";
    return this.clean(text);
  }

  flush(): { text: string; tags: number } {
    // A block that never closed: its drafted tail stays swallowed.
    if (this.inCall || this.inDsml) this.pending = "";
    const result = stripDSML(this.pending);
    this.tags += result.tags;
    this.emitted += result.text;
    this.pending = "";
    return { text: this.emitted, tags: this.tags };
  }
}
