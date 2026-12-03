import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export type ShellChoice = "pwsh" | "bash";

export interface Config {
  providerUrl: string;
  apiKey: string;
  model: string;
  maxContext: number;
  shell: ShellChoice;
  systemPrompt: string;
}

const DEFAULT_MODEL = "deepseek-v4.1-flash-uncensored-gsq-rco-iq2_xxs";
const DEFAULT_URL = "http://127.0.0.1:8080/v1";
const DEFAULT_MAX_CONTEXT = 262_144;

const DEFAULT_SYSTEM_PROMPT = [
  "You are cucode, a terminal coding agent for DeepSeek 4.1 Flash.",
  "You can read files, write files, list directories, and run commands with Git Bash or pwsh.",
  "Use tools to inspect and change the workspace when needed.",
  "Keep answers concise, concrete, and easy to follow.",
].join(" ");

const CONFIG_DIR = join(homedir(), ".cucode");
export const CONFIG_FILE = join(CONFIG_DIR, "config.json");

const DEFAULTS: Config = {
  providerUrl: DEFAULT_URL,
  apiKey: "",
  model: DEFAULT_MODEL,
  maxContext: DEFAULT_MAX_CONTEXT,
  shell: "bash",
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
};

export function loadConfig(): Config {
  const config: Config = { ...DEFAULTS };

  if (existsSync(CONFIG_FILE)) {
    try {
      const saved = JSON.parse(readFileSync(CONFIG_FILE, "utf8")) as Partial<Config>;
      if (typeof saved.providerUrl === "string" && saved.providerUrl.trim()) config.providerUrl = saved.providerUrl.trim();
      if (typeof saved.apiKey === "string") config.apiKey = saved.apiKey;
      if (typeof saved.model === "string" && saved.model.trim()) config.model = saved.model.trim();
      if (typeof saved.maxContext === "number" && Number.isFinite(saved.maxContext) && saved.maxContext > 0) {
        config.maxContext = Math.floor(saved.maxContext);
      }
      if (saved.shell === "bash" || saved.shell === "pwsh") config.shell = saved.shell;
      if (typeof saved.systemPrompt === "string" && saved.systemPrompt.trim()) config.systemPrompt = saved.systemPrompt;
    } catch (error) {
      console.error(`cucode: could not read ${CONFIG_FILE}: ${(error as Error).message}`);
    }
  }

  // Environment variables win over the saved file.
  if (process.env.CUCODE_PROVIDER_URL) config.providerUrl = process.env.CUCODE_PROVIDER_URL;
  if (process.env.CUCODE_API_KEY !== undefined) config.apiKey = process.env.CUCODE_API_KEY;
  if (process.env.CUCODE_MODEL) config.model = process.env.CUCODE_MODEL;
  if (process.env.CUCODE_MAX_CONTEXT) {
    const n = Number(process.env.CUCODE_MAX_CONTEXT);
    if (Number.isFinite(n) && n > 0) config.maxContext = Math.floor(n);
  }
  if (process.env.CUCODE_SHELL === "bash" || process.env.CUCODE_SHELL === "pwsh") {
    config.shell = process.env.CUCODE_SHELL;
  }

  return config;
}

export function saveConfig(config: Config): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2) + "\n", { encoding: "utf8" });
}
