const DSML_TAG_PATTERN = /<\s*\/?\s*[|｜]\s*DSML\s*[|｜]\s*[^>]*>/gi;

export interface DSMLResult {
  text: string;
  tags: number;
  detected: boolean;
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
