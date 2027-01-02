// Built-in subagents plugin. The worker runtime and its public record types
// remain in subagents.ts; this module owns the tool and its prompt contribution.

import { workerBudget } from "./capacity";
import { displayToolArguments } from "../text";
import { configuredToolDefinitions } from "../tools";
import {
  SUBAGENT_LOG_CHARS,
  SUBAGENT_TOOLS,
  newSubagentWorker,
  runSubagent,
  subagentBudget,
  type SubagentResult,
} from "../subagents";
import type { PluginContext } from "../plugins";
import type { PluginToolContext } from "../surfaces";

export const manifest = {
  id: "subagents",
  name: "Subagents",
  version: "1.0.0",
  description: "Bounded read-only worker conversations and delegation tools.",
  builtIn: true,
  defaultEnabled: true,
} as const;

function budgetFor(context: PluginToolContext): number {
  if (context.providerCapability === null) return 0;
  if (context.providerCapability) return workerBudget(context.providerCapability);
  return subagentBudget(context.config);
}

function noSlotMessage(context: PluginToolContext): string {
  return (
    `[subagent did not run: the provider decodes ${context.config.providerParallel || "an unknown number of"} ` +
    "conversation(s) at a time, so there is no slot for a worker. Do the reading yourself, or ask the " +
    "user to start the server with two or more batch slots.`]"
  );
}

async function executeSubagent(args: Record<string, unknown>, context: PluginToolContext): Promise<string> {
  const task = String(args.task ?? "").trim();
  if (!task) throw new Error("subagent requires a task");
  const budget = budgetFor(context);
  if (budget < 1) return noSlotMessage(context);

  const workerTools = configuredToolDefinitions(context.config).filter((tool) =>
    (SUBAGENT_TOOLS as readonly string[]).includes(tool.function.name),
  );
  const worker = newSubagentWorker(task, String(args.scope ?? ""));
  const controller = new AbortController();
  const signal = context.signal;
  const stopTurn = () => controller.abort();
  if (signal) {
    if (signal.aborted) stopTurn();
    else signal.addEventListener("abort", stopTurn, { once: true });
  }
  let cancelNotice = "";
  worker.cancel = () => {
    cancelNotice = "cancelled by the user";
    controller.abort();
  };
  context.subagent?.started(worker);
  let result: SubagentResult;
  try {
    result = await runSubagent(
      { task, scope: worker.scope, maxSteps: Number(args.maxSteps ?? 0) || undefined },
      {
        config: context.config,
        cwd: context.cwd,
        tools: workerTools,
        signal: controller.signal,
        runTool: async (workerName, rawArguments, _workerConfig, _workerCwd) => {
          if (!(SUBAGENT_TOOLS as readonly string[]).includes(workerName)) {
            return `[${workerName} is not available to a subagent: it reads and searches, it does not change things]`;
          }
          if (!context.runTool) return `[${workerName} is not available to a subagent: no nested tool runner]`;
          return context.runTool(workerName, rawArguments, { mode: "build", signal: controller.signal });
        },
        onEvent: (event) => {
          if (event.type === "acquired") {
            worker.startedAt = Date.now();
            worker.tail = "round 1 · thinking";
          } else if (event.type === "round") {
            worker.steps = event.step;
            if (event.content.trim()) {
              worker.log.push({ kind: "assistant", text: event.content.trim(), t: Date.now() });
            }
            worker.tail = `round ${event.step} · ${event.content.trim() ? "said something" : "calling tools"}`;
          } else {
            worker.toolCalls += 1;
            worker.log.push({
              kind: "tool",
              text: `${event.name}(${displayToolArguments(event.arguments)})\n${event.output.slice(0, SUBAGENT_LOG_CHARS)}${event.output.length > SUBAGENT_LOG_CHARS ? "…[shown in the pane, capped]" : ""}`,
              t: Date.now(),
            });
            worker.tail = `round ${worker.steps} · ${event.name}`;
          }
          if (worker.log.length > 60) worker.log.splice(0, worker.log.length - 60);
          context.subagent?.progress(worker);
        },
      },
    );
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    context.subagent?.finished(worker, { error: cancelNotice || why, cancelled: !!cancelNotice });
    if (!cancelNotice) throw error;
    return (
      `[subagent ${worker.id} stopped: the user closed its tab (${why}). It had used ` +
      `${worker.steps} round(s) and ${worker.toolCalls} tool call(s). Work without it.]`
    );
  } finally {
    signal?.removeEventListener("abort", stopTurn);
  }
  if (result.refused) {
    context.subagent?.finished(worker, { error: result.refused });
    return `[subagent did not run: ${result.refused}. Work without it.]`;
  }
  context.subagent?.finished(worker, { report: result.report });
  return `[subagent report - ${result.steps} round(s), ${result.toolCalls} tool call(s)]\n${result.report}`;
}

export function activate(ctx: PluginContext): void {
  ctx.registerTool({
    definition: {
      type: "function",
      function: {
        name: "subagent",
        description:
          "Hand one bounded reading task to a fresh conversation and take back only its report. The worker " +
          "starts with no memory of this chat, reads with its own tools (read_file, glob, grep, shell) and " +
          "cannot write, so the grep output and file scrolls it wades through never enter this " +
          "conversation's prompt. cucode offers it only while the provider decodes two or more " +
          "conversations at once - it reads the server's own slot count, and one spare slot means one " +
          "worker at a time. Use it for \"where is X handled\", \"which of these files writes Y\", or a " +
          "survey whose raw output you would rather not carry: not for a change you are about to make " +
          "yourself. The brief must be self-contained - the worker cannot see this conversation - so name " +
          "the paths, the question and the shape of the answer.",
        parameters: {
          type: "object",
          properties: {
            task: { type: "string", description: "The whole brief: what to find out, and what the report should say." },
            scope: { type: "string", description: "Paths, symbols or names to start from (optional)." },
            maxSteps: { type: "integer", description: "Tool rounds the worker may use (default 12, ceiling 24)." },
          },
          required: ["task"],
        },
      },
    },
    surfaces: ["code"],
    purpose: "Run a bounded read-only worker conversation and return only its report.",
    enabled: (context) => budgetFor(context) >= 1,
    disabledMessage: (context) => budgetFor(context) >= 1 ? undefined : noSlotMessage(context),
    execute: executeSubagent,
  });
  ctx.registerPromptSection({
    id: "subagents",
    surfaces: ["code"],
    text: (_state, config) => subagentBudget(config) >= 1
      ? "Subagent delegation is available: the subagent tool can run a bounded read-only worker and return only its report."
      : "",
  });
}
