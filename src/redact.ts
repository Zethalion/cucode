import type { Config } from "./config";

const API_TOKEN_PATTERN = /\bsk-[A-Za-z0-9_-]{10,}\b/g;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~-]{8,}\b/gi;

export function redactSecrets(text: string, config: Config): string {
  if (!text) return text;

  let output = text;
  if (config.apiKey) {
    output = output.split(config.apiKey).join("********");
  }
  output = output.replace(API_TOKEN_PATTERN, "********");
  output = output.replace(BEARER_PATTERN, "Bearer ********");
  return output;
}
