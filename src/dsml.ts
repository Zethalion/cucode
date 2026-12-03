const DSML_TAG_PATTERN = /<\s*\/?\s*[|｜]\s*DSML\s*[|｜]\s*[^>]*>/gi;

const INVOKE_BLOCK_PATTERN =
  /<\s*[|｜]\s*DSML\s*[|｜]\s*invoke\b([^>]*)>([\s\S]*?)<\s*\/\s*[|｜]\s*DSML\s*[|｜]\s*invoke\s*>/gi;

const PARAMETER_BLOCK_PATTERN =
  /<\s*[|｜]\s*DSML\s*[|｜]\s*parameter\b([^>]*)>([\s\S]*?)<\s*\/\s*[|｜]\s*DSML\s*[|｜]\s*parameter\s*>/gi;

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
  const text = input.replace(DSML_TAG_PATTERN, () => {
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

    const args: Record<string, string> = {};
    PARAMETER_BLOCK_PATTERN.lastIndex = 0;
    let parameterMatch: RegExpExecArray | null;
    while ((parameterMatch = PARAMETER_BLOCK_PATTERN.exec(inner)) !== null) {
      const parameterName = attribute(parameterMatch[1], "name");
      if (parameterName) args[parameterName] = parameterMatch[2].trim();
    }

    // Some providers put plain JSON inside the invoke block.
    if (!Object.keys(args).length) {
      const rawInner = inner.trim();
      if (rawInner) {
        try {
          const parsed = JSON.parse(rawInner);
          if (parsed && typeof parsed === "object") {
            for (const [key, value] of Object.entries(parsed)) {
              args[key] = String(value);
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

  private clean(value: string): string {
    const result = stripDSML(value);
    this.tags += result.tags;
    this.emitted += result.text;
    return result.text;
  }

  feed(chunk: string): string {
    this.pending += chunk;
    const lastOpen = this.pending.lastIndexOf("<");

    // A trailing "<...>"-less fragment may be an incomplete DSML tag.
    if (lastOpen >= 0 && !this.pending.slice(lastOpen).includes(">")) {
      const output = this.pending.slice(0, lastOpen);
      this.pending = this.pending.slice(lastOpen);
      return this.clean(output);
    }

    const output = this.pending;
    this.pending = "";
    return this.clean(output);
  }

  flush(): { text: string; tags: number } {
    const result = stripDSML(this.pending);
    this.tags += result.tags;
    this.emitted += result.text;
    this.pending = "";
    return { text: this.emitted, tags: this.tags };
  }
}
