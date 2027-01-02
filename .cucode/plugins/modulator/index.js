// Optional cucode wrapper for PathGuided Modulator.
// The wrapper is disabled by default; enable it with `/plugins enable modulator`
// after setting modulatorPath (or MODULATOR_PATH) to a Modulator checkout.

import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const CAPABILITIES = {
  tell: true,
  change_input: true,
  change_output: true,
  refuse_call: true,
  refuse_finish: true,
  isolated_review: false,
  cancel_observation: true,
};

const TOOL_NAMES = {
  read_file: "read",
  write_file: "write",
  edit_file: "edit",
  shell: "bash",
  glob: "find",
  grep: "grep",
};

let runtimePromise = null;
let activationError = null;
let reportedActivationError = false;
let disposed = false;
const sessions = new Map();

function setting(ctx, key, fallback = "") {
  const value = ctx.config?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

function sessionId(state) {
  const cleaned = String(state?.session?.id ?? "cucode-session")
    .replace(/[^A-Za-z0-9._:-]/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 128);
  return cleaned || "cucode-session";
}

function canonicalTool(name) {
  return TOOL_NAMES[name] ?? name;
}

function pathFromArgs(args) {
  for (const key of ["path", "file_path", "target_path", "cwd"]) {
    if (typeof args?.[key] === "string" && args[key]) return args[key];
  }
  return null;
}

function commandFromArgs(tool, args) {
  return tool === "bash" && typeof args?.command === "string" ? args.command : null;
}

function unlimitedFacts(tool, args) {
  if (tool !== "bash" || typeof args?.command !== "string" || Object.hasOwn(args, "timeout")) return {};
  const command = args.command;
  const background = /(?:&\s*$|\bnohup\b|\bbackground\b)/i.test(command);
  const migration = /\b(?:migrate|migration|prisma\s+migrate|dbml)\b/i.test(command);
  const test = /\b(?:test|tests|typecheck|type-check|tsc|lint|vitest|jest|pytest|mix\s+test)\b/i.test(command);
  return {
    unlimited_command: !background && !migration,
    unlimited_test_run: test && !background && !migration,
    unlimited_root_search: /(?:^|\s)find\s+\/(?:\s|$)/.test(command),
  };
}

function phaseFor(role) {
  return role === "build" ? "build-1" : role === "review" ? "review-1" : "chat";
}

function promptHash(state) {
  const content = state?.messages?.[0]?.content;
  return `sha256:${createHash("sha256").update(typeof content === "string" ? content : "").digest("hex")}`;
}

function outputLines(text) {
  return text ? text.split(/\r\n|\r|\n/).length : 0;
}

function baseEvent(ctx, state, session, type, turn) {
  return {
    schema_version: "pathguided-modulator-event/v2",
    session_id: session.id,
    phase: phaseFor(session.role),
    role: session.role,
    turn,
    seq: session.seq++,
    type,
    model: ctx.config?.model || "unknown-model",
  };
}

function getSession(state, role) {
  const id = sessionId(state);
  let session = sessions.get(id);
  if (!session) {
    session = {
      id,
      role,
      turn: 0,
      seq: 0,
      callIndex: 0,
      started: false,
      calls: new Map(),
    };
    sessions.set(id, session);
  }
  return session;
}

function injectMessages(state, messages) {
  const content = messages.filter((message) => typeof message === "string" && message.length > 0).join("\n\n");
  if (!content || !Array.isArray(state?.messages)) return;
  const last = state.messages[state.messages.length - 1];
  const index = last?.role === "user" ? state.messages.length - 1 : state.messages.length;
  state.messages.splice(index, 0, { role: "system", content });
  state.tokensUsed = Number(state.tokensUsed ?? 0) + Math.ceil(content.length / 4);
}

async function importModulator(ctx) {
  const root = resolve(setting(ctx, "modulatorPath", join(ctx.cwd, "tmp", "modulator")));
  const load = (relative) => import(pathToFileURL(join(root, relative)).href);
  const [
    { createOpenCodePluginRuntime },
    { createPiAdapter },
    { createDefaultRegistry },
    { captureObservationsForEvent },
    { formatModulatorNotes },
  ] = await Promise.all([
    load("src/adapters/opencode/adapter.mjs"),
    load("src/adapters/pi/adapter.mjs"),
    load("src/detectors/index.mjs"),
    load("src/adapters/opencode/observations.mjs"),
    load("src/adapters/reminder-format.mjs"),
  ]);

  const registry = createDefaultRegistry();
  const stateDir = resolve(setting(ctx, "modulatorStateDir", join(process.env.CUCODE_HOME || homedir(), ".cucode", "modulator")));
  const host = {
    name: "cucode",
    adapter_id: "cucode",
    display_name: "cucode Modulator Adapter",
    capabilities: { ...CAPABILITIES },
    builtInRules: {},
    tools: {
      read: "read_file",
      write: "write_file",
      edit: "edit_file",
      bash: "shell",
      find: "glob",
      grep: "grep",
      ls: "glob",
    },
  };
  const role = setting(ctx, "modulatorRole", "build");
  const mode = setting(ctx, "modulatorMode", "active");
  // Modulator's runtime owns pack discovery, trust, records, and fail-closed
  // activation. The Pi adapter supplies the richer delivery contract used here.
  const runtime = await createOpenCodePluginRuntime(
    {},
    { cwd: ctx.cwd, role, mode, stateDir, registry, includeUniversal: true },
    process.env,
    host,
  );
  if (runtime.mode === "off") return { runtime, adapter: null, registry, captureObservationsForEvent, formatModulatorNotes };

  const current = runtime.adapter.getCapabilities();
  const adapter = createPiAdapter({
    cwd: ctx.cwd,
    scratchDir: join(stateDir, "scratch"),
    registry,
    adapter_id: "cucode",
    display_name: "cucode Modulator Adapter",
    capabilities: current.capabilities,
    budgets: current.budgets,
    storage: current.storage,
    mode: runtime.mode,
    enforceCheckoutBoundary: false,
  });
  return { runtime, adapter, registry, captureObservationsForEvent, formatModulatorNotes };
}

async function loadRuntime(ctx) {
  const loaded = await runtimePromise;
  if (!loaded) throw activationError ?? new Error("Modulator is not installed");
  return loaded;
}

function reportActivationError(ctx, error) {
  if (reportedActivationError) return;
  reportedActivationError = true;
  activationError = error instanceof Error ? error : new Error(String(error));
  ctx.log(`Modulator activation failed: ${activationError.message}`);
}

async function emitStart(ctx, loaded, state, session) {
  const { runtime, adapter, captureObservationsForEvent } = loaded;
  const event = {
    ...baseEvent(ctx, state, session, "start", 0),
    call_id: null,
    start: {
      mode: runtime.mode,
      task_id: session.id,
      parent_session_id: null,
      review_depth: 0,
      prompt_prefix_sha256: promptHash(state),
    },
    observations: captureObservationsForEvent({
      cwd: ctx.cwd,
      eventType: "start",
      role: session.role,
      disabledRules: runtime.config?.disabledRules ?? [],
    }),
    timestamp: new Date().toISOString(),
  };
  const decision = runtime.engine.evaluate(event);
  const delivery = adapter.createDeliveryContext({ startAsMessage: true });
  const outcomes = await adapter.applyDecision(decision, event, delivery);
  runtime.engine.reportDelivery(outcomes);
  injectMessages(state, delivery.turnTailMessages ?? []);
  session.started = true;
  session.turn = 1;
}

async function onTurnStart(ctx, event) {
  try {
    const loaded = await loadRuntime(ctx);
    const state = event.state;
    if (!loaded.adapter || !state?.session?.id) return;
    const session = getSession(state, loaded.runtime.role);
    if (!session.started) {
      await emitStart(ctx, loaded, state, session);
      return;
    }
    session.turn += 1;
    session.callIndex = 0;
  } catch (error) {
    reportActivationError(ctx, error);
  }
}

async function onToolCall(ctx, event) {
  try {
    const loaded = await loadRuntime(ctx);
    const state = event.state;
    if (!loaded.adapter || !state?.session?.id) return {};
    const session = getSession(state, loaded.runtime.role);
    if (!session.started) await emitStart(ctx, loaded, state, session);
    const tool = canonicalTool(event.name);
    const args = event.args && typeof event.args === "object" && !Array.isArray(event.args) ? event.args : {};
    const callId = String(event.callId ?? `call-${session.seq + 1}`).slice(0, 128);
    const callIndex = session.callIndex++;
    const path = pathFromArgs(args);
    const command = commandFromArgs(tool, args);
    const turn = Math.max(1, session.turn);
    const modEvent = {
      ...baseEvent(ctx, state, session, "tool_call", turn),
      call_id: callId,
      tool,
      input: args,
      ...(path ? { path } : {}),
      ...(command ? { command } : {}),
      call_index: callIndex,
      turn_call_count: callIndex + 1,
      observations: loaded.captureObservationsForEvent({
        cwd: ctx.cwd,
        eventType: "tool_call",
        role: session.role,
        tool,
        path,
        command,
        toolInput: args,
        extraFacts: unlimitedFacts(tool, args),
      }),
      timestamp: new Date().toISOString(),
    };
    const decision = loaded.runtime.engine.evaluate(modEvent);
    const delivery = loaded.adapter.createDeliveryContext({ toolInput: args });
    const outcomes = await loaded.adapter.applyDecision(decision, modEvent, delivery);
    loaded.runtime.engine.reportDelivery(outcomes);
    session.calls.set(callId, { tool, input: args, turn, callIndex });
    if (delivery.block?.block) return { refusal: delivery.block.reason || "Tool call refused by Modulator." };
    if (!delivery.toolInput) return {};
    // Modulator's limit_command_time transform uses seconds; cucode's shell
    // tool accepts milliseconds. Only convert a transform-added timeout, never
    // a timeout supplied by the model in cucode's native units.
    const input = delivery.inputRewrite && tool === "bash" && args.timeout === undefined &&
      typeof delivery.toolInput.timeout === "number"
      ? { ...delivery.toolInput, timeout: delivery.toolInput.timeout * 1000 }
      : delivery.toolInput;
    session.calls.set(callId, { tool, input, turn, callIndex });
    return { args: input };
  } catch (error) {
    reportActivationError(ctx, error);
    return { refusal: `Modulator activation failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function onToolResult(ctx, event) {
  try {
    const loaded = await loadRuntime(ctx);
    const state = event.state;
    if (!loaded.adapter || !state?.session?.id) return {};
    const session = getSession(state, loaded.runtime.role);
    const callId = String(event.callId ?? "call").slice(0, 128);
    const tracked = session.calls.get(callId) ?? {
      tool: canonicalTool(event.name),
      input: event.args && typeof event.args === "object" ? event.args : {},
      turn: Math.max(1, session.turn),
      callIndex: session.callIndex,
    };
    const output = String(event.output ?? "");
    const excerpt = output.slice(0, 65_536);
    const truncated = excerpt.length < output.length;
    const isError = Boolean(event.isError ?? event.error);
    const path = pathFromArgs(tracked.input);
    const command = commandFromArgs(tracked.tool, tracked.input);
    const turn = Math.max(1, tracked.turn ?? session.turn);
    const modEvent = {
      ...baseEvent(ctx, state, session, "tool_result", turn),
      call_id: callId,
      tool: tracked.tool,
      is_error: isError,
      output_excerpt: excerpt,
      output_bytes: Buffer.byteLength(output, "utf8"),
      output_lines: outputLines(output),
      ...(truncated ? { truncated: true } : {}),
      ...(path ? { path } : {}),
      ...(command ? { command } : {}),
      call_index: tracked.callIndex ?? 0,
      turn_call_count: 1,
      observations: loaded.captureObservationsForEvent({
        cwd: ctx.cwd,
        eventType: "tool_result",
        role: session.role,
        tool: tracked.tool,
        path,
        command,
        isError,
        exitCode: typeof event.exitCode === "number" ? event.exitCode : null,
        outputExcerpt: output,
        outputText: output,
        outputTruncated: truncated,
        toolInput: tracked.input,
      }),
      timestamp: new Date().toISOString(),
    };
    const decision = loaded.runtime.engine.evaluate(modEvent);
    const delivery = loaded.adapter.createDeliveryContext({
      toolResult: { text: output, isError, content: [{ type: "text", text: output }] },
    });
    const outcomes = await loaded.adapter.applyDecision(decision, modEvent, delivery);
    loaded.runtime.engine.reportDelivery(outcomes);
    const settled = loaded.adapter.settleTells(session.id, callId);
    loaded.runtime.engine.reportDelivery(settled.outcomes);
    session.calls.delete(callId);
    const notes = [...settled.messages, ...(delivery.appendedToolNotes ?? [])];
    const formatted = notes.length ? loaded.formatModulatorNotes(notes) : "";
    const transformed = delivery.toolResult?.text ?? output;
    return { output: [transformed, formatted].filter(Boolean).join("\n\n") };
  } catch (error) {
    reportActivationError(ctx, error);
    return {};
  }
}

async function onFinish(ctx, event) {
  try {
    const loaded = await loadRuntime(ctx);
    const state = event.state;
    if (!loaded.adapter || !state?.session?.id) return {};
    const session = getSession(state, loaded.runtime.role);
    if (!session.started) return {};
    const finishStatus = event.finishStatus ?? "attempt";
    const turn = Math.max(1, session.turn);
    const modEvent = {
      ...baseEvent(ctx, state, session, "finish", turn),
      call_id: null,
      finish_status: finishStatus,
      finish_kind: "reply",
      ...(event.stopReason ? { reason: String(event.stopReason).slice(0, 4000) } : {}),
      observations: loaded.captureObservationsForEvent({
        cwd: ctx.cwd,
        eventType: "finish",
        role: session.role,
        finishStatus,
      }),
      timestamp: new Date().toISOString(),
    };
    const decision = loaded.runtime.engine.evaluate(modEvent);
    const delivery = loaded.adapter.createDeliveryContext();
    const outcomes = await loaded.adapter.applyDecision(decision, modEvent, delivery);
    loaded.runtime.engine.reportDelivery(outcomes);
    const settled = loaded.adapter.settleTells(session.id, null);
    loaded.runtime.engine.reportDelivery(settled.outcomes);
    const refusal = delivery.finishRefusal?.reason ?? null;
    const tail = [...settled.messages, ...(delivery.turnTailMessages ?? [])];
    const continuation = [
      ...tail,
      refusal ? `${refusal}\n\nContinue the task and resolve the unresolved checks before finishing.` : "",
    ].filter(Boolean).join("\n\n");
    return {
      ...(refusal ? { refusal } : {}),
      ...(continuation ? { continuation } : {}),
    };
  } catch (error) {
    reportActivationError(ctx, error);
    return { refusal: `Modulator activation failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

async function dispose(ctx) {
  if (disposed) return;
  disposed = true;
  try {
    const loaded = await runtimePromise;
    if (!loaded?.runtime) return;
    await loaded.runtime.engine.flushRecords?.();
    await loaded.runtime.controller?.hooks?.dispose?.();
  } catch (error) {
    reportActivationError(ctx, error);
  }
  sessions.clear();
}

export function activate(ctx) {
  disposed = false;
  runtimePromise = importModulator(ctx).catch((error) => {
    reportActivationError(ctx, error);
    return null;
  });
  ctx.registerHook("sessionStart", ({ state }) => {
    if (state?.session?.id) sessions.delete(sessionId(state));
  });
  ctx.registerHook("turnStart", (event) => onTurnStart(ctx, event));
  ctx.registerHook("toolCall", (event) => onToolCall(ctx, event));
  ctx.registerHook("toolResult", (event) => onToolResult(ctx, event));
  ctx.registerHook("finish", (event) => onFinish(ctx, event));
  ctx.registerHook("shutdown", () => dispose(ctx));
  ctx.registerStatusSegment({
    id: "modulator",
    text: () => activationError ? "modulator:error" : `modulator:${setting(ctx, "modulatorRole", "build")}`,
  });
  ctx.onDispose(() => {
    sessions.clear();
    void dispose(ctx);
  });
}
