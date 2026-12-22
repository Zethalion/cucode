export type DSMLDialect = "1017" | "1214";

const DSML_TAG_PATTERN = /<\s*\/?\s*[|｜]\s*DSML\s*[|｜]\s*[^>]*>/gi;

// DS4 1214 leaks plain <DSML> tags and plain <invoke>functions.*</invoke> /
// to=functions.* tool-call spellings alongside the 1017 DSML dialect.
const PLAIN_DSML_TAG_PATTERN = /<\s*\/?\s*DSML\b[^>]*>/gi;

const INVOKE_BLOCK_PATTERN =
  /<\s*[|｜]\s*DSML\s*[|｜]\s*invoke\b([^>]*)>([\s\S]*?)<\s*\/\s*[|｜]\s*DSML\s*[|｜]\s*invoke\s*>/gi;

const PLAIN_INVOKE_BLOCK_PATTERN =
  /<\s*invoke\b([^>]*)>([\s\S]*?)<\s*\/\s*invoke\s*>/gi;

const PLAIN_INVOKE_TAG_PATTERN = /<\s*(?:invoke\b[^>]*|\/\s*invoke\s*)>/gi;

const PARAMETER_BLOCK_PATTERN =
  /<\s*[|｜]\s*DSML\s*[|｜]\s*parameter\b([^>]*)>([\s\S]*?)<\s*\/\s*[|｜]\s*DSML\s*[|｜]\s*parameter\s*>/gi;

const PLAIN_PARAMETER_BLOCK_PATTERN =
  /<\s*parameter\b([^>]*)>([\s\S]*?)<\s*\/\s*parameter\s*>/gi;

const TO_FUNCTIONS_CALL_PATTERN =
  /\bto=functions\.([A-Za-z0-9_]+)\b(?:\s*(\{[\s\S]*?\})?)?/gi;

const TO_FUNCTIONS_TAG_PATTERN = /\bto=functions\.[A-Za-z0-9_]+\b/gi;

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
  const quoted = attrs.match(new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i"));
  if (quoted) return quoted[1];
  const bare = attrs.match(new RegExp(`\\b${name}\\s*=\\s*([^\\s>]+)`, "i"));
  return bare?.[1];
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
export function stripDSML(input: string, dialect: DSMLDialect = "1017"): DSMLResult {
  let tags = 0;
  let text = input.replace(TOOL_CALL_BLOCK_PATTERN, () => {
    tags += 1;
    return "";
  });
  text = text.replace(DSML_TAG_PATTERN, () => {
    tags += 1;
    return "";
  });
  text = text.replace(TOOL_CALL_TAG_PATTERN, () => {
    tags += 1;
    return "";
  });

  if (dialect === "1214") {
    text = text.replace(PLAIN_DSML_TAG_PATTERN, () => {
      tags += 1;
      return "";
    });
    text = text.replace(PLAIN_INVOKE_BLOCK_PATTERN, () => {
      tags += 1;
      return "";
    });
    text = text.replace(PLAIN_INVOKE_TAG_PATTERN, () => {
      tags += 1;
      return "";
    });
    text = text.replace(TO_FUNCTIONS_CALL_PATTERN, () => {
      tags += 1;
      return "";
    });
    text = text.replace(TO_FUNCTIONS_TAG_PATTERN, () => {
      tags += 1;
      return "";
    });
  }

  return { text, tags, detected: tags > 0 };
}

export function hasDSML(input: string, dialect: DSMLDialect = "1017"): boolean {
  DSML_TAG_PATTERN.lastIndex = 0;
  if (DSML_TAG_PATTERN.test(input)) return true;
  if (dialect === "1214") {
    PLAIN_DSML_TAG_PATTERN.lastIndex = 0;
    return PLAIN_DSML_TAG_PATTERN.test(input);
  }
  return false;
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
export function stripToolCallBlocks(input: string, dialect: DSMLDialect = "1017"): { text: string; blocks: number } {
  let blocks = 0;
  let text = input.replace(TOOL_CALL_BLOCK_PATTERN, () => {
    blocks += 1;
    return "";
  });
  if (dialect === "1214") {
    text = text.replace(PLAIN_INVOKE_BLOCK_PATTERN, () => {
      blocks += 1;
      return "";
    });
  }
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
export function extractDSMLToolCalls(input: string, dialect: DSMLDialect = "1017"): DSMLParseResult {
  const tags = stripDSML(input, dialect).tags;
  const toolCalls: DSMLToolCall[] = [];
  let text = input;

  const parseParameters = (inner: string): Record<string, unknown> => {
    const args: Record<string, unknown> = {};
    const patterns = dialect === "1214"
      ? [PARAMETER_BLOCK_PATTERN, PLAIN_PARAMETER_BLOCK_PATTERN]
      : [PARAMETER_BLOCK_PATTERN];
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      let parameterMatch: RegExpExecArray | null;
      while ((parameterMatch = pattern.exec(inner)) !== null) {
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
    }
    return args;
  };

  const parseJsonObject = (raw: string): Record<string, unknown> | undefined => {
    if (!raw.trim()) return undefined;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // ignore; not JSON
    }
    return undefined;
  };

  const addCall = (name: string, args: Record<string, unknown>) => {
    toolCalls.push({
      id: `dsml_call_${toolCalls.length}`,
      name,
      arguments: JSON.stringify(args),
    });
  };

  INVOKE_BLOCK_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = INVOKE_BLOCK_PATTERN.exec(text)) !== null) {
    const attrs = match[1];
    const inner = match[2];
    const name = attribute(attrs, "name");
    const args = parseParameters(inner);

    // Some providers put plain JSON inside the invoke block.
    if (!Object.keys(args).length) {
      const parsed = parseJsonObject(inner.trim());
      if (parsed) {
        for (const [key, value] of Object.entries(parsed)) args[key] = value;
      }
    }

    if (name) addCall(name, args);

    text = text.slice(0, match.index) + text.slice(match.index + match[0].length);
    INVOKE_BLOCK_PATTERN.lastIndex = 0;
  }

  if (dialect === "1214") {
    PLAIN_INVOKE_BLOCK_PATTERN.lastIndex = 0;
    let plainMatch: RegExpExecArray | null;
    while ((plainMatch = PLAIN_INVOKE_BLOCK_PATTERN.exec(text)) !== null) {
      const attrs = plainMatch[1];
      const inner = plainMatch[2];
      let name = attribute(attrs, "name");
      if (!name) {
        const fn = inner.trim().match(/^functions\.([A-Za-z0-9_]+)\b/i);
        if (fn) name = fn[1];
      }
      const args = parseParameters(inner);
      if (!Object.keys(args).length) {
        const parsed = parseJsonObject(inner.trim());
        if (parsed) {
          for (const [key, value] of Object.entries(parsed)) args[key] = value;
        }
      }
      if (name) addCall(name, args);
      text = text.slice(0, plainMatch.index) + text.slice(plainMatch.index + plainMatch[0].length);
      PLAIN_INVOKE_BLOCK_PATTERN.lastIndex = 0;
    }

    TO_FUNCTIONS_CALL_PATTERN.lastIndex = 0;
    let toMatch: RegExpExecArray | null;
    while ((toMatch = TO_FUNCTIONS_CALL_PATTERN.exec(text)) !== null) {
      const name = toMatch[1];
      const rawJson = toMatch[2]?.trim();
      const args = rawJson ? (parseJsonObject(rawJson) ?? {}) : {};
      addCall(name, args);
      text = text.slice(0, toMatch.index) + text.slice(toMatch.index + toMatch[0].length);
      TO_FUNCTIONS_CALL_PATTERN.lastIndex = 0;
    }
  }

  const cleaned = stripDSML(text, dialect);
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
  private inPlainInvoke = false;
  // The tool-call text the last feed() swallowed (drafted arguments, whole
  // blocks, the opening tag). The caller counts it as generated tokens: the
  // model really did produce it, and without it the live tok/s and ctx
  // readouts sit frozen for the whole tool-call stretch of the stream.
  public lastSwallowed = "";

  // The scraping is calibrated for DeepSeek-family markup. Engines that
  // translate tool calls natively (profile "dsml": false) serve their own
  // dialects instead - closers like <tool_call|> the scans below cannot
  // terminate - so for those models every chunk must pass through untouched.
  constructor(private enabled = true, private dialect: DSMLDialect = "1017") {}

  private clean(value: string): string {
    const result = stripDSML(value, this.dialect);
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

    if (this.inPlainInvoke) {
      const close = /<\s*\/\s*invoke\s*>/i.exec(text);
      if (!close) {
        const lt = text.lastIndexOf("<");
        this.pending = lt >= 0 && !text.slice(lt).includes(">") ? text.slice(lt) : "";
        this.lastSwallowed = text.slice(0, text.length - this.pending.length);
        return "";
      }
      this.lastSwallowed = text.slice(0, close.index + close[0].length);
      text = text.slice(close.index + close[0].length);
      this.inPlainInvoke = false;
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
    if (this.dialect === "1214") {
      guard = 0;
      while (guard++ < 64) {
        PLAIN_INVOKE_BLOCK_PATTERN.lastIndex = 0;
        const block = PLAIN_INVOKE_BLOCK_PATTERN.exec(text);
        if (!block) break;
        text = text.slice(0, block.index) + text.slice(block.index + block[0].length);
        this.lastSwallowed += block[0];
        this.tags += 1;
      }
      guard = 0;
      while (guard++ < 64) {
        TO_FUNCTIONS_CALL_PATTERN.lastIndex = 0;
        const block = TO_FUNCTIONS_CALL_PATTERN.exec(text);
        if (!block) break;
        text = text.slice(0, block.index) + text.slice(block.index + block[0].length);
        this.lastSwallowed += block[0];
        this.tags += 1;
      }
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
    if (this.dialect === "1214") {
      const plainInvokeOpen = /<\s*invoke\b[^>]*>/i.exec(text);
      if (plainInvokeOpen) {
        const before = text.slice(0, plainInvokeOpen.index);
        this.lastSwallowed += text.slice(plainInvokeOpen.index);
        this.pending = "";
        this.inPlainInvoke = true;
        return this.clean(before);
      }
      const toOpen = /\bto=functions\.[A-Za-z0-9_]+\b(?:\s*\{)?/i.exec(text);
      if (toOpen && text.slice(toOpen.index).includes("{") && !text.slice(toOpen.index).includes("}")) {
        const before = text.slice(0, toOpen.index);
        this.lastSwallowed += text.slice(toOpen.index);
        this.pending = "";
        return this.clean(before);
      }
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
    if (this.inCall || this.inDsml || this.inPlainInvoke) this.pending = "";
    const result = stripDSML(this.pending, this.dialect);
    this.tags += result.tags;
    this.emitted += result.text;
    this.pending = "";
    return { text: this.emitted, tags: this.tags };
  }
}
