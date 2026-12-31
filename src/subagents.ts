/**
 * Subagents: a second conversation beside this one, inside the provider's limit.
 *
 * The provider states how many conversations it decodes at once. That number
 * minus this thread is the whole budget - the provider gives the limit, and this
 * file spends no more of it than the server has places for. A subagent is a
 * fresh conversation with one bounded brief and read-only tools: the thirty grep
 * outputs and file scrolls happen over there, and only the report comes back, so
 * the reading never enters this conversation's prompt.
 *
 * The budget is enforced here with a semaphore, not by hoping: two workers asked
 * for on a two-slot server (one left after this thread) run one at a time, and a
 * server with a single slot gets no workers at all - measured on such a serve,
 * two conversations sent together took 26.6 s and 32.0 s against 7.0 s for one
 * alone, because a parked cache saves a later re-read and does not make room now.
 *
 * `runTool` and the tool list are injected by the caller (tools.ts) so this
 * module never imports the tool registry: the worker's executor is the host's
 * own, and tools.ts stays the only place tools are declared.
 */

import { streamChat, systemMessage, type ChatMessage } from "./api";
import type { Config } from "./config";
import { workerBudget } from "./plugins/capacity";
import { projectRulesForWorker } from "./projectdocs";

/** How many tool rounds a worker gets before it must report. */
export const SUBAGENT_DEFAULT_STEPS = 12;
/** A worker's hard ceiling, whatever the caller asks for. */
export const SUBAGENT_MAX_STEPS = 24;
/** How much of the report reaches the main conversation. */
export const SUBAGENT_REPORT_CHARS = 6_000;

/** What a worker may call. The reading is its job; the writing stays here. */
export const SUBAGENT_TOOLS = ["read_file", "glob", "grep", "shell"] as const;

/**
 * The worker's live record, so the user can watch it in a header tab instead of
 * waiting blind on the report: what it was asked, how far it got, and what it
 * read along the way. `startedAt` is 0 while the worker waits behind the
 * provider's slot budget, exactly like a queued shell job.
 */
export interface SubagentWorker {
  id: number;
  /** The whole brief, as the caller handed it over. */
  task: string;
  scope: string;
  /** Rounds and tool calls used so far. */
  steps: number;
  toolCalls: number;
  /** True once the run ended: report, refusal, cancel or failure. */
  done: boolean;
  /** The user closed the tab and asked the worker to stop. */
  killed: boolean;
  /** Date.now() when generation actually began; 0 while queued. */
  startedAt: number;
  /** Date.now() when it ended; 0 while running. */
  endedAt: number;
  /** Last progress note ("round 3 · grep"), for the monitor strip. */
  tail: string;
  /** The worker's own session, already capped for display. Never the wire log. */
  log: SubagentLogEntry[];
  /** The final report, empty until the run ends. */
  report: string;
  /** Ask the worker to stop now (closing its tab). Installed by the caller. */
  cancel(): void;
}
/** One displayed line of a worker's session. */
export interface SubagentLogEntry {
  kind: "user" | "assistant" | "tool" | "info";
  text: string;
  t: number;
}

/** Hooks the calling surface installs to show a delegated worker. */
export interface SubagentHooks {
  started: (worker: SubagentWorker) => void;
  progress: (worker: SubagentWorker) => void;
  finished: (
    worker: SubagentWorker,
    outcome: { report?: string; error?: string; cancelled?: boolean },
  ) => void;
}

/** How much of one tool result the pane shows. */
export const SUBAGENT_LOG_CHARS = 1_200;

/** Live progress from inside a run, for whoever is showing it to the user. */
export type SubagentProgressEvent =
  /** A slot freed and the first request went out: the worker is really running. */
  | { type: "acquired" }
  /** One generation round came back; `content` is what the worker said. */
  | { type: "round"; step: number; content: string }
  /** One tool call and its output (capped here, the pane shows the same). */
  | { type: "tool"; name: string; arguments: string; output: string };

let nextWorkerId = 1;

/** A fresh worker record, before anything has run. */
export function newSubagentWorker(task: string, scope: string): SubagentWorker {
  const worker: SubagentWorker = {
    id: nextWorkerId++,
    task,
    scope,
    steps: 0,
    toolCalls: 0,
    done: false,
    killed: false,
    startedAt: 0,
    endedAt: 0,
    tail: "queued (waiting for a free worker slot)",
    log: [],
    report: "",
    cancel() {},
  };
  worker.log.push({ kind: "user", text: task, t: Date.now() });
  return worker;
}

/** The worker's first tab label lives in ui.ts beside shellJobLabel. */

export interface SubagentRequest {
  /** The whole brief: one question, what to answer, and in what form. */
  task: string;
  /** Paths, symbols or names the brief touches; grounds the worker's first step. */
  scope?: string;
  maxSteps?: number;
  maxReportChars?: number;
}

export interface SubagentDeps {
  config: Config;
  cwd: string;
  /** The worker's tool list, already filtered to what a reader may use. */
  tools: readonly unknown[];
  /** The host's tool executor, injected to keep the import graph one-way. */
  runTool: (name: string, rawArguments: string, config: Config, cwd: string) => Promise<string>;
  signal?: AbortSignal;
  /** Progress for the caller to show while the worker reads. */
  onStep?: (step: number, note: string) => void;
  /** The same progress with its content, for a caller showing the session. */
  onEvent?: (event: SubagentProgressEvent) => void;
  /** Slots the provider can run workers in. Defaults to the detected budget. */
  budget?: number;
}

export interface SubagentResult {
  /** The worker's final answer, capped. Empty when it never ran. */
  report: string;
  /** Generation rounds the worker used. */
  steps: number;
  /** Tool calls it made along the way. */
  toolCalls: number;
  /** Set when the worker did not run at all, in words for the model to read. */
  refused?: string;
}

/** Workers running now, and the queue behind them. */
let inUse = 0;
const waiting: Array<() => void> = [];

/** Live view for tests and for the status line: how many slots are taken. */
export function subagentLoad(): { inUse: number; waiting: number } {
  return { inUse, waiting: waiting.length };
}

/** The budget this config can spend: the provider's slots, minus this thread. */
export function subagentBudget(config: Config): number {
  return workerBudget({ parallel: config.providerParallel, parked: config.providerParked });
}

/** Take a slot, or wait for one to free. Abandonable, because Esc must land. */
async function acquire(budget: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw new Error("subagent cancelled");
  if (inUse < budget) {
    inUse += 1;
    return;
  }
  await new Promise<void>((resolve, reject) => {
    const wake = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    const abort = () => {
      // An aborted waiter must not consume the next release notification.
      const index = waiting.indexOf(wake);
      if (index >= 0) waiting.splice(index, 1);
      signal?.removeEventListener("abort", abort);
      reject(new Error("subagent cancelled"));
    };
    waiting.push(wake);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
  inUse += 1;
}

function release(): void {
  inUse = Math.max(0, inUse - 1);
  const next = waiting.shift();
  if (next) next();
}

/** The worker's system line: what it is, what it owes, and what it may touch. */
export function subagentBrief(
  cwd: string,
  scope?: string,
  maxReportChars = SUBAGENT_REPORT_CHARS,
  rules = "",
): string {
  const ground = scope && scope.trim() ? `\nWhere to look: ${scope.trim()}` : "";
  const ruleBlock = rules.trim()
    ? `\nProject rules from AGENTS.md - follow them while reading; they bound what counts as the answer.\n${rules.trim()}`
    : "";
  return (
    "You are a subagent inside cucode: a fresh, temporary conversation working one reading task, " +
    "with no memory of the conversation that sent you.\n" +
    "Answer the task and nothing else. Use tools to find out, never to guess: read before you claim. " +
    "You may read and search and run commands, but you must not change anything - the conversation " +
    "that sent you does the editing.\n" +
    `When you know the answer, stop calling tools and write the report: dense prose with exact file paths, ` +
    `line numbers and short quoted excerpts, under ${maxReportChars} characters. No preamble, no restating ` +
    `the task. If the answer is not there, say what you searched and what you found instead.` +
    `\nWorking directory: ${cwd}${ground}${ruleBlock}`
  );
}

/**
 * Run one subagent to its report. Returns `refused` (and spends no generation)
 * when the provider has no slot for a second conversation.
 */
export async function runSubagent(req: SubagentRequest, deps: SubagentDeps): Promise<SubagentResult> {
  const budget = deps.budget ?? subagentBudget(deps.config);
  if (budget < 1) {
    const decoded = Number(deps.config.providerParallel) || 0;
    return {
      report: "",
      steps: 0,
      toolCalls: 0,
      refused:
        decoded <= 1
          ? `the provider decodes ${decoded || "an unknown number of"} conversation(s) at a time, so there is no slot to run a worker in`
          : `no worker slot is left`,
    };
  }
  const maxSteps = Math.max(1, Math.min(req.maxSteps ?? SUBAGENT_DEFAULT_STEPS, SUBAGENT_MAX_STEPS));
  const maxReportChars = Math.max(500, req.maxReportChars ?? SUBAGENT_REPORT_CHARS);

  await acquire(budget, deps.signal);
  deps.onEvent?.({ type: "acquired" });
  try {
    const messages: ChatMessage[] = [
      systemMessage(
        subagentBrief(
          deps.cwd,
          req.scope,
          maxReportChars,
          deps.config.projectDocsEnabled ? projectRulesForWorker(deps.cwd) : "",
        ),
      ),
      { role: "user", content: req.task.trim() },
    ];
    let step = 0;
    let toolCalls = 0;
    let report = "";
    for (; step < maxSteps; step += 1) {
      const res = await streamChat({
        config: deps.config,
        messages,
        tools: deps.tools,
        signal: deps.signal,
      });
      messages.push({
        role: "assistant",
        content: res.content,
        ...(res.reasoning ? { reasoning_content: res.reasoning } : {}),
        ...(res.toolCalls.length ? { tool_calls: res.toolCalls } : {}),
      });
      if (res.content.trim()) report = res.content.trim();
      deps.onEvent?.({ type: "round", step: step + 1, content: res.content });
      if (!res.toolCalls.length) break;
      for (const call of res.toolCalls) {
        toolCalls += 1;
        deps.onStep?.(step + 1, call.function.name);
        let output: string;
        try {
          output = await deps.runTool(call.function.name, call.function.arguments, deps.config, deps.cwd);
        } catch (error) {
          // A worker that cannot read one file keeps going: the failure is a
          // sentence in its context, not the end of its run.
          output = `[${call.function.name} failed: ${error instanceof Error ? error.message : String(error)}]`;
        }
        deps.onEvent?.({
          type: "tool",
          name: call.function.name,
          arguments: call.function.arguments,
          output,
        });
        messages.push({ role: "tool", content: output, tool_call_id: call.id, name: call.function.name });
      }
    }
    if (!report && step >= maxSteps) {
      // The rounds are spent and the report is still owed. Ask once with no
      // tools at all: the worker cannot call again, so it answers from what it
      // read. Measured on the live serve, a worker given six rounds used all six
      // on tool calls and came back with an empty report - the shortfall was
      // named and nothing else, which is not what a worker is for.
      try {
        const wrap = await streamChat({
          config: deps.config,
          messages: [
            ...messages,
            {
              role: "user",
              content: `That was your last round: ${toolCalls} tool call(s) over ${step} round(s), and no report. Write the report now from what you have already read - paths, line numbers, what you could not determine. No more tool calls.`,
            },
          ],
          tools: [],
          signal: deps.signal,
        });
        if (wrap.content.trim()) {
          report = `${wrap.content.trim()}\n[written after the worker used its ${step} rounds; it could not continue reading]`;
        }
      } catch {
        // An aborted or failed wrap-up leaves the shortfall note below.
      }
    }
    if (!report) {
      report =
        toolCalls > 0
          ? `[the worker used ${toolCalls} tool call(s) across ${step} round(s) and produced no report]`
          : "[the worker answered nothing]";
    }
    return {
      report: report.length > maxReportChars ? `${report.slice(0, maxReportChars)}…[truncated]` : report,
      steps: step,
      toolCalls,
    };
  } finally {
    release();
  }
}
