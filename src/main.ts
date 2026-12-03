#!/usr/bin/env bun
import { createInterface } from "node:readline";

import { CONFIG_FILE, loadConfig, saveConfig, type Config } from "./config";
import { TOOL_DEFINITIONS, runTool } from "./tools";
import { estimateContextTokens, estimateTokens, streamChat, type ChatMessage } from "./api";
import {
  renderScreen,
  type Entry,
  type MenuField,
  type MenuState,
} from "./ui";

type Key =
  | { kind: "char"; ch: string }
  | { kind: "esc" }
  | { kind: "enter" }
  | { kind: "tab" }
  | { kind: "backspace" }
  | { kind: "ctrl-c" }
  | { kind: "ctrl-d" }
  | { kind: "up" }
  | { kind: "down" }
  | { kind: "left" }
  | { kind: "right" };

interface AppState {
  entries: Entry[];
  messages: ChatMessage[];
  tokensUsed: number;
  speed: number | null;
  streaming: boolean;
  input: string;
  menu: MenuState | null;
  abort: AbortController | null;
  firstTokenAt: number | null;
  outputTokens: number;
}

let config: Config = loadConfig();

const state: AppState = {
  entries: [],
  messages: [{ role: "system", content: config.systemPrompt }],
  tokensUsed: 0,
  speed: null,
  streaming: false,
  input: "",
  menu: null,
  abort: null,
  firstTokenAt: null,
  outputTokens: 0,
};

state.tokensUsed = estimateContextTokens(state.messages);

let rawMode = false;
let useAltScreen = Boolean((process.stdout as any).isTTY);
let cleaned = false;
let renderTimer: ReturnType<typeof setTimeout> | null = null;

function cols(): number {
  return Math.max(20, Number(process.stdout.columns) || Number(process.env.COLUMNS) || 100);
}

function rows(): number {
  return Math.max(8, Number(process.stdout.rows) || Number(process.env.LINES) || 30);
}

function drawNow(): void {
  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }

  const screen = renderScreen({
    cols: cols(),
    rows: rows(),
    config,
    entries: state.entries,
    input: state.input,
    menu: state.menu,
    speed: state.speed,
    usedTokens: state.tokensUsed,
    streaming: state.streaming,
  });

  process.stdout.write("\x1b[H\x1b[2J");
  process.stdout.write(screen.lines.join("\n"));
  process.stdout.write(`\x1b[${screen.cursorRow};${screen.cursorCol}H`);
}

function requestRender(): void {
  if (renderTimer) return;
  renderTimer = setTimeout(() => {
    renderTimer = null;
    drawNow();
  }, 20);
}

function info(text: string): void {
  state.entries.push({ kind: "info", text });
  drawNow();
}

function openMenu(): void {
  state.menu = {
    open: true,
    fields: [
      { key: "providerUrl", label: "Provider URL", value: config.providerUrl },
      { key: "apiKey", label: "API key", value: config.apiKey },
      { key: "model", label: "Model", value: config.model },
      { key: "maxContext", label: "Max context", value: String(config.maxContext) },
    ],
    index: 0,
    notice: "",
  };
  drawNow();
}

function currentField(): MenuField | undefined {
  return state.menu?.fields[state.menu.index];
}

function saveMenu(): void {
  const menu = state.menu;
  if (!menu) return;

  const get = (key: MenuField["key"]): string => {
    const field = menu.fields.find((f) => f.key === key);
    return field?.value ?? "";
  };

  const providerUrl = get("providerUrl").trim();
  const model = get("model").trim();
  const apiKey = get("apiKey");
  const maxContext = Number(get("maxContext").trim());

  if (!providerUrl) {
    menu.notice = "Provider URL is required.";
    drawNow();
    return;
  }
  if (!model) {
    menu.notice = "Model is required.";
    drawNow();
    return;
  }
  if (!Number.isFinite(maxContext) || maxContext <= 0 || !Number.isInteger(maxContext)) {
    menu.notice = "Max context must be a positive integer.";
    drawNow();
    return;
  }

  config.providerUrl = providerUrl;
  config.model = model;
  config.apiKey = apiKey;
  config.maxContext = maxContext;
  saveConfig(config);

  state.menu = null;
  info(`Config saved to ${CONFIG_FILE}`);
}

function handleMenuKey(key: Key): void {
  const menu = state.menu;
  if (!menu) return;

  if (key.kind === "esc") {
    state.menu = null;
    info("Config menu closed. Changes discarded.");
    return;
  }

  if (key.kind === "ctrl-c") {
    if (state.streaming) state.abort?.abort();
    else quit(0);
    return;
  }

  if (key.kind === "ctrl-d") {
    quit(0);
    return;
  }

  if (key.kind === "enter") {
    saveMenu();
    return;
  }

  if (key.kind === "tab" || key.kind === "down") {
    menu.index = (menu.index + 1) % menu.fields.length;
    menu.notice = "";
    drawNow();
    return;
  }

  if (key.kind === "up") {
    menu.index = (menu.index - 1 + menu.fields.length) % menu.fields.length;
    menu.notice = "";
    drawNow();
    return;
  }

  const field = currentField();
  if (!field) return;

  if (key.kind === "backspace") {
    field.value = field.value.slice(0, -1);
    menu.notice = "";
    drawNow();
  } else if (key.kind === "char") {
    field.value += key.ch;
    menu.notice = "";
    drawNow();
  }
}

function decodeKeys(text: string): Key[] {
  const keys: Key[] = [];

  for (let i = 0; i < text.length; ) {
    const codePoint = text.codePointAt(i);
    if (codePoint === undefined) break;
    const ch = String.fromCodePoint(codePoint);
    const charLength = ch.length;

    if (ch === "\x1b") {
      const next = text[i + 1];
      if (next === "[" || next === "O") {
        let j = i + 2;
        while (j < text.length && !/[A-Za-z~]/.test(text[j])) j += 1;
        if (j < text.length) {
          const final = text[j];
          if (final === "A") keys.push({ kind: "up" });
          else if (final === "B") keys.push({ kind: "down" });
          else if (final === "C") keys.push({ kind: "right" });
          else if (final === "D") keys.push({ kind: "left" });
          i = j + 1;
          continue;
        }
      }
      keys.push({ kind: "esc" });
      i += 1;
      continue;
    }

    if (ch === "\r" || ch === "\n") {
      keys.push({ kind: "enter" });
      i += 1;
      continue;
    }
    if (ch === "\t") {
      keys.push({ kind: "tab" });
      i += 1;
      continue;
    }
    if (ch === "\x7f" || ch === "\b") {
      keys.push({ kind: "backspace" });
      i += 1;
      continue;
    }
    if (ch === "\x03") {
      keys.push({ kind: "ctrl-c" });
      i += 1;
      continue;
    }
    if (ch === "\x04") {
      keys.push({ kind: "ctrl-d" });
      i += 1;
      continue;
    }

    if (codePoint >= 32) {
      keys.push({ kind: "char", ch });
    }
    i += charLength;
  }

  return keys;
}

function cleanup(): void {
  if (cleaned) return;
  cleaned = true;

  if (rawMode) {
    try {
      (process.stdin as any).setRawMode(false);
    } catch {
      // ignore
    }
  }

  process.stdout.write("\x1b[?25h");
  if (useAltScreen) process.stdout.write("\x1b[?1049l");
}

function quit(code = 0): void {
  cleanup();
  process.exit(code);
}

function handleKey(key: Key): void {
  if (state.menu) {
    handleMenuKey(key);
    return;
  }

  if (key.kind === "esc") {
    openMenu();
    return;
  }

  if (key.kind === "enter") {
    submit();
    return;
  }

  if (key.kind === "ctrl-c") {
    if (state.streaming) {
      state.abort?.abort();
    } else {
      quit(0);
    }
    return;
  }

  if (key.kind === "ctrl-d") {
    quit(0);
    return;
  }

  if (key.kind === "backspace") {
    state.input = state.input.slice(0, -1);
    drawNow();
    return;
  }

  if (key.kind === "char") {
    state.input += key.ch;
    drawNow();
    return;
  }

  // Arrow keys / tab are ignored outside the menu.
}

function submit(): void {
  const line = state.input;
  if (!line.trim()) {
    drawNow();
    return;
  }

  if (line.startsWith("/")) {
    state.input = "";
    handleSlash(line);
    return;
  }

  if (state.streaming) {
    info("Generation is in progress. Press Ctrl-C to interrupt.");
    return;
  }

  state.input = "";
  submitPrompt(line.trim());
}

function handleSlash(line: string): void {
  const body = line.slice(1);
  const command = body.split(/\s+/)[0] ?? "";
  const rest = body.slice(command.length).trim();

  switch (command) {
    case "help":
      info(
        [
          "Commands:",
          "  /help              show this help",
          "  /quit, /exit       leave cucode",
          "  /clear             reset the conversation",
          "  /config            open the config menu (same as ESC)",
          "  /model <name>      set the model",
          "  /url <url>         set the provider base URL",
          "  /key <key|clear>   set or clear the API key",
          "  /shell <bash|pwsh> set the tool shell",
          "  /maxctx <n>        set the maximum context size",
          "  /system <text>     set the system prompt",
          "  /status            show current settings",
          "  /tools             list tools",
          "",
          "Keys: ESC config menu · Enter send · Ctrl-C interrupt/quit · Ctrl-D quit",
        ].join("\n"),
      );
      return;

    case "quit":
    case "exit":
      quit(0);
      return;

    case "clear":
      state.messages = [{ role: "system", content: config.systemPrompt }];
      state.entries = [];
      state.tokensUsed = estimateContextTokens(state.messages);
      state.speed = null;
      info("Conversation cleared.");
      return;

    case "config":
    case "menu":
      openMenu();
      return;

    case "model":
      if (!rest) {
        info(`Current model: ${config.model}`);
      } else {
        config.model = rest;
        saveConfig(config);
        info(`Model set to ${config.model}`);
      }
      return;

    case "url":
      if (!rest) {
        info(`Current provider URL: ${config.providerUrl}`);
      } else {
        config.providerUrl = rest;
        saveConfig(config);
        info(`Provider URL set to ${config.providerUrl}`);
      }
      return;

    case "key":
      if (!rest || rest === "clear" || rest === "-") {
        config.apiKey = "";
        saveConfig(config);
        info("API key cleared.");
      } else {
        config.apiKey = rest;
        saveConfig(config);
        info("API key set.");
      }
      return;

    case "shell":
      if (rest !== "bash" && rest !== "pwsh") {
        info("Usage: /shell bash | pwsh");
      } else {
        config.shell = rest;
        saveConfig(config);
        info(`Tool shell set to ${rest}`);
      }
      return;

    case "maxctx":
      if (!rest) {
        info(`Current max context: ${config.maxContext}`);
      } else {
        const n = Number(rest);
        if (!Number.isFinite(n) || n <= 0 || !Number.isInteger(n)) {
          info("Max context must be a positive integer.");
        } else {
          config.maxContext = n;
          saveConfig(config);
          info(`Max context set to ${n}`);
        }
      }
      return;

    case "system":
      if (!rest) {
        info(`Current system prompt: ${config.systemPrompt}`);
      } else {
        config.systemPrompt = rest;
        state.messages[0] = { role: "system", content: rest };
        state.tokensUsed = estimateContextTokens(state.messages);
        saveConfig(config);
        info("System prompt updated.");
      }
      return;

    case "status":
      info(
        [
          `model:      ${config.model}`,
          `provider:   ${config.providerUrl}`,
          `shell:      ${config.shell === "bash" ? "bash (Git Bash)" : "pwsh"}`,
          `max ctx:    ${config.maxContext.toLocaleString("en-US")}`,
          `used ctx:   ${state.tokensUsed.toLocaleString("en-US")}`,
          `tok/s:      ${state.speed === null ? "—" : state.speed.toFixed(1)}`,
          `config:     ${CONFIG_FILE}`,
        ].join("\n"),
      );
      return;

    case "tools":
      info(TOOL_DEFINITIONS.map((tool) => `  ${tool.function.name} — ${tool.function.description}`).join("\n"));
      return;

    default:
      info(`Unknown command "${command}". Use /help.`);
  }
}

function submitPrompt(text: string): void {
  state.entries.push({ kind: "user", text });
  state.messages.push({ role: "user", content: text });
  drawNow();
  void runTurn();
}

async function runTurn(): Promise<void> {
  if (state.streaming) return;

  state.streaming = true;
  state.firstTokenAt = null;
  state.outputTokens = 0;
  state.speed = 0;

  const controller = new AbortController();
  state.abort = controller;
  drawNow();

  try {
    let iterations = 0;

    while (iterations < 16) {
      const reasoningEntry: Entry = { kind: "reasoning", text: "" };
      const assistantEntry: Entry = { kind: "assistant", text: "" };
      state.entries.push(reasoningEntry, assistantEntry);

      const result = await streamChat({
        config,
        messages: state.messages,
        tools: TOOL_DEFINITIONS,
        signal: controller.signal,
        onContent: (chunk) => {
          assistantEntry.text += chunk;
          state.outputTokens += estimateTokens(chunk);
          if (state.firstTokenAt === null) state.firstTokenAt = performance.now();
          const elapsed = Math.max(0.05, (performance.now() - state.firstTokenAt) / 1000);
          state.speed = state.outputTokens / elapsed;
          requestRender();
        },
        onReasoning: (chunk) => {
          reasoningEntry.text += chunk;
          requestRender();
        },
      });

      assistantEntry.text = result.content;
      reasoningEntry.text = result.reasoning;

      if (result.dsmlTags > 0) {
        info(`DSML tag detected in model output; stripped ${result.dsmlTags} tag(s).`);
      }

      const usageTotal = result.usage?.total_tokens;

      if (result.usage?.completion_tokens !== undefined && state.firstTokenAt !== null) {
        const elapsed = Math.max(0.05, (performance.now() - state.firstTokenAt) / 1000);
        state.speed = result.usage.completion_tokens / elapsed;
      }

      if (result.content || result.toolCalls.length) {
        state.messages.push({
          role: "assistant",
          content: result.content,
          tool_calls: result.toolCalls.length ? result.toolCalls : undefined,
        });
      }

      if (usageTotal !== undefined) state.tokensUsed = usageTotal;
      else state.tokensUsed = estimateContextTokens(state.messages);

      if (result.toolCalls.length === 0) break;

      for (const call of result.toolCalls) {
        const args = call.function.arguments || "{}";
        state.entries.push({ kind: "tool", text: `${call.function.name}(${args})` });
        drawNow();

        let output: string;
        try {
          output = await runTool(call.function.name, args, config, process.cwd());
        } catch (error) {
          output = `Tool error: ${(error as Error).message}`;
        }

        state.entries.push({ kind: "tool", text: output });
        state.messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.function.name,
          content: output,
        });
        drawNow();
      }

      iterations += 1;
    }

    if (iterations >= 16) info("Stopped after 16 tool iterations.");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.toLowerCase().includes("abort")) {
      info("Generation interrupted.");
    } else {
      state.entries.push({ kind: "error", text: message });
    }
  } finally {
    state.streaming = false;
    state.abort = null;
    drawNow();
  }
}

function attachInput(): void {
  const stdin = process.stdin as any;

  if (typeof stdin.setRawMode === "function") {
    try {
      stdin.setRawMode(true);
      rawMode = true;
    } catch {
      rawMode = false;
    }

    stdin.resume();
    stdin.on("data", (buffer: Buffer) => {
      const text = Buffer.isBuffer(buffer) ? buffer.toString("utf8") : String(buffer);
      for (const key of decodeKeys(text)) handleKey(key);
    });
    return;
  }

  // Fallback for environments where Bun cannot provide raw mode.
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  rl.on("line", (line) => {
    for (const key of decodeKeys(line)) handleKey(key);
    handleKey({ kind: "enter" });
  });
  rl.on("close", () => {
    if (state.streaming) {
      state.abort?.abort();
      setTimeout(() => quit(0), 100);
    } else {
      quit(0);
    }
  });
}

function start(): void {
  if (useAltScreen) process.stdout.write("\x1b[?1049h\x1b[?25h");
  attachInput();
  drawNow();

  process.stdout.on("resize", requestRender);
  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    if (state.streaming) state.abort?.abort();
    else quit(0);
  });
}

start();
