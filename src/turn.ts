// The turn engine: prompt submission, queue draining, shell-job views,
// approval and served-model gating, and the runTurn loop itself. Carved
// from main.ts in phase 9 of the main-split refactor, verbatim; every
// write lands on AppState or moves with the zone, so there are no seams.

import { isShellNotice, parseFileReferences } from "./dispatch";
import { CALL_BOX_LINE_LIMIT, MEMORY_TOOLS, activeTab, applySystemPrompt, logAction, markUserPromptStarted, memoryReinjectAfterCompact, memorySavedThisSession, refineSessionTitle, saveCompactSnapshot, saveCurrentSession, scheduleSaveCurrentSession, showCompactionSummary, state, switchTab, syncProjectDocs, tabs } from "./sessions";
import { invokePluginHook, invokePluginHookAsync, pluginCompaction, surfaceFor } from "./surfaces";
import { ChatMessage, estimateContextTokens, estimateTokens, fitMessagesToWindow, parseContextOverflow, sanitizeWireToolCalls, streamChat } from "./api";
import type { ToolCall } from "./api";
import { Config, DEFAULT_MODEL, mcpToolEnabled, saveConfig } from "./config";
import { reasoningVisibleFor } from "./mode";
import { debugCall } from "./debug";
import { splitDiffBlock } from "./diff";
import { VISION_DETAIL_SIDE, imageCropFor, isImagePath, loadImage, loadVisionImage, parseImageCrop, parseVisionSide, peekImage } from "./plugins/image";
import { liveInstancePids, spawnedPids } from "./instances";
import { callMcpTool, isMcpToolName } from "./mcp";
import { getMemory, setMemorySource } from "./memory";
import { personaMemoryScope } from "./plugins/personaProfiles";
import { allToolDefinitions, mcpConns } from "./menu";
import { applyProfile, profileForModel } from "./modelProfiles";
import { parseSuggestions } from "./pickers";
import { appendTurnSample } from "./stats";
import { recordWallTime } from "./walltime";
import { detectProviderModel } from "./provider";
import { redactSecrets } from "./redact";
import { addEntry, bumpTranscript, drawNow, popupBudget, requestRender } from "./render";
import { appendSessionEntries, appendSessionEntry, heuristicTitle } from "./session";
import { KILL_VERB_RE, ProtectedTargets, ShellJob, ancestorChain, findListeningPid, isDangerousCommand, isTreeKillCommand } from "./shell";
import type { SubagentWorker } from "./subagents";
import { TOOL_SLOTS } from "./taskpool";
import { armSpeedTargets, clearSpeedTargetIfOwned, foldRequestSpeed, postSpeedSample, startDeferredStartupDetection, startSpeedWorker, stopSpeedWorker } from "./telemetry";
import { stripControls } from "./text";
import { afterToolResult, beforeToolCall, readFileForPrompt, runTool, type OutsideAnswer, type OutsidePolicy } from "./tools";
import { Entry, formatToolCall } from "./ui";
import { displayPath, grantDirFor, isOutside } from "./workspace";
import type { AppState } from "./main";
import { chatNote, config, info, start, startModelDetection } from "./main";
import { resolve as resolvePath } from "node:path";

// Chat prompts are auto-saved as persona memory notes, but a greeting or a
// two-word line is not a durable fact. Keep the memory index useful for every
// profile by storing only substantive prompts.
const CHAT_MEMORY_MIN_CHARS = 24;
function chatPromptShouldBeRemembered(text: string, attachmentCount = 0): boolean {
  const flat = text.replace(/\s+/g, " ").trim();
  if (attachmentCount > 0 && flat.length > 0) return true;
  if (flat.length < CHAT_MEMORY_MIN_CHARS) return false;
  return flat.split(/\s+/).filter(Boolean).length >= 4;
}
function chatMemoryContent(text: string, attachmentPaths: string[]): string {
  const base = text.replace(/\s+/g, " ").trim();
  if (!attachmentPaths.length) return base;
  const names = attachmentPaths.join(", ");
  return `${base}\n[attached files: ${names}]`.slice(0, 400);
}


/**
 * A background shell notice is a tool result, so it collapses into the same
 * capped box as other tool outputs instead of flooding the transcript as
 * plain prose while the turn is streaming/generating.
 */
function shellNoticeEntry(text: string): Entry {
  return {
    kind: "tool",
    text,
    fileRead: true,
    collapsed: true,
    toolName: "shell",
  };
}

export function submitPrompt(text: string, st: AppState = state): void {
  st.resumePending = false;
  st.resumeAfterTurn = false;
  const shellNotice = isShellNotice(text);
  if (!shellNotice) markUserPromptStarted();
  // The user typed something: show them the conversation again. A delivered
  // shell result does not: an open output pane stays open (its result is in
  // the transcript either way, and the tab is still there to reopen).
  if (!shellNotice) {
    if (st.sessionView !== "chat") st.scrollOffset = 0;
    st.jobView = null;
    st.jobViewKind = "shell";
    st.sessionView = "chat";
  }
  const refs = shellNotice ? [] : parseFileReferences(text);
  const blocks: string[] = [];
  const attachedImages: string[] = [];

  logAction("prompt", { text: redactSecrets(text, config) });
  addEntry(shellNotice ? shellNoticeEntry(text) : { kind: "user", text }, st);
  st.suggestions = null;

  for (const ref of refs) {
    // An `@` reference reads wherever the user pointed it: free, but said out
    // loud the first time it lands in a directory outside the workspace, so an
    // attachment from someone else's folder is never a silent act.
    const attachNote = outsideReadNotice(st, process.cwd(), ref.path);
    if (attachNote) addEntry({ kind: "info", text: attachNote }, st);
    try {
      if (isImagePath(ref.path)) {
        const abs = resolvePath(process.cwd(), ref.path);
        attachedImages.push(abs);
        const note = config.imageVision
          ? `[image: ${abs} — shown to the user as a thumbnail in the chat. The picture is attached to this message: analyse its content with your vision.]`
          : `[image: ${abs} — shown to the user as a thumbnail in the chat. Its pixels are not returned as text.]`;
        blocks.push(`Attached image ${ref.path}:\n${note}`);
        addEntry({
          kind: "tool",
          text: note,
          fileRead: true,
          imagePath: abs,
          collapsed: true,
        }, st);
        logAction("attach", { path: ref.path, ok: true, image: true });
        info(`Attached ${ref.raw}`);
        continue;
      }
      const output = readFileForPrompt(ref.path, config, process.cwd());
      blocks.push(`Attached file ${ref.path}:\n${redactSecrets(output, config)}`);
      addEntry({
        kind: "tool",
        text: redactSecrets(output, config),
        fileRead: true,
        filePath: ref.path,
        collapsed: true,
      }, st);
      logAction("attach", { path: ref.path, ok: true });
      info(`Attached ${ref.raw}`);
    } catch (error) {
      const message = (error as Error).message;
      blocks.push(`Attached file ${ref.path}:\nCould not read: ${message}`);
      logAction("attach", { path: ref.path, ok: false, error: message });
      info(`Could not read ${ref.raw}: ${message}`);
    }
  }

  const content = blocks.length
    ? `${text}\n\nAttached files:\n\n${blocks.join("\n\n")}`
    : text;

  // Auto-name the session the moment its first prompt arrives: cut a short
  // title from the prompt so the resume picker shows something meaningful
  // right away; refineSessionTitle() polishes it after the first reply.
  if (st.titleState === "default") {
    const title = stripControls(heuristicTitle(text));
    if (title) {
      st.session.name = title;
      st.titleState = "heuristic";
      if (st === state) setMemorySource(title);
      logAction("session_autotitle", { source: "prompt", title });
    }
  }

  const userMessage: ChatMessage = { role: "user", content };
  // Ingest/refresh the workspace AGENTS.md / HANDOVER.md BEFORE this user
  // message lands: while the session has no user turn the head is still
  // rewritable, so a fresh session carries the files in the system prompt
  // (added before the first prompt ships, like thinking-level detection).
  // Once a user turn exists the head is frozen and a change rides the tail.
  syncProjectDocs(st);
  st.messages.push(userMessage);
  const attachmentPaths = refs.map((ref) => ref.path);
  invokePluginHook("promptSubmit", { state: st, text, attachmentPaths });
  drawNow();
  scheduleSaveCurrentSession(st);
  if (attachedImages.length && config.imageVision) {
    // The model is meant to see attached pictures: encode them first so the
    // vision tower actually receives them, then start the turn.
    void Promise.all(attachedImages.map((p) => loadVisionImage(p)))
      .then((urls) => {
        const good = urls.filter((u): u is string => u !== null);
        if (good.length) userMessage.images = good;
        void runTurn(st);
      })
      .catch(() => void runTurn(st));
  } else {
    void runTurn(st);
  }
}

/** Background shell jobs, keyed by id; each remembers the tab that started
 * it so results land in the right conversation. Drives the subtask tabs in
 * the header and the animated status spinner. `inspected` records whether the
 * user ever opened the job's tab: a job nobody looked at retires its tab once
 * the result has been delivered into the conversation, while an inspected one
 * stays open until the user closes it with its ×. */
export const shellJobs = new Map<number, { job: ShellJob; owner: AppState; inspected: boolean }>();

/**
 * Subagent workers, keyed by their own id, with the tab that delegated to them.
 * A worker is a subtask like a background shell — it gets a header tab and an
 * output pane — but the two registries count ids separately, so a pane id is
 * only meaningful together with the tab's `jobViewKind`. `inspected` follows the
 * shell rule: a worker nobody opened retires its tab when the report lands, an
 * opened one stays until the user closes it.
 */
export const workerJobs = new Map<number, { worker: SubagentWorker; owner: AppState; inspected: boolean }>();

/** Register a delegated worker and start drawing its tab. */
export function onSubagentStarted(worker: SubagentWorker, owner: AppState = state): void {
  workerJobs.set(worker.id, { worker, owner, inspected: false });
  drawNow();
}

/** A worker's run is over: freeze its record and retire an unwatched tab. */
export function onSubagentFinished(
  worker: SubagentWorker,
  outcome: { report?: string; error?: string; cancelled?: boolean },
): void {
  const entry = workerJobs.get(worker.id);
  worker.done = true;
  worker.endedAt = Date.now();
  worker.report = outcome.report ?? "";
  worker.tail = worker.killed
    ? "stopped by the user"
    : outcome.error
      ? `failed: ${outcome.error}`
      : `report ready (${worker.steps} round(s), ${worker.toolCalls} tool call(s))`;
  worker.log.push({
    kind: outcome.error || worker.killed ? "info" : "assistant",
    text: outcome.error
      ? `[the worker stopped: ${outcome.error}]`
      : worker.killed
        ? "[stopped: the user closed this worker's tab]"
        : worker.report || "[the worker answered nothing]",
    t: Date.now(),
  });
  // Same retirement rule as a shell subtask: a tab the user never opened has
  // done its job once the report is back in the conversation.
  if (entry && !entry.inspected && !worker.killed) {
    workerJobs.delete(worker.id);
    if (entry.owner.jobView === worker.id && entry.owner.jobViewKind === "worker") {
      entry.owner.jobView = null;
      entry.owner.jobViewKind = "shell";
    }
  }
  drawNow();
}

/** Workers still running (a finished one keeps its tab, not the spinner). */
export function runningWorkerCount(): number {
  let n = 0;
  for (const { worker } of workerJobs.values()) if (!worker.done) n += 1;
  return n;
}

/**
 * Click on a worker tab's body: open that worker's own pane, exactly like a
 * shell subtask's. The pane belongs to the owning session, so Esc or a session
 * tab returns to the conversation; clicking the same tab again closes it.
 */
export function focusWorkerTab(id: number): void {
  const entry = workerJobs.get(id);
  if (!entry) return;
  const ownerIndex = tabs.indexOf(entry.owner);
  if (ownerIndex < 0) return;
  entry.inspected = true;
  entry.owner.statsPopup = false;
  entry.owner.sessionView = "chat";
  if (ownerIndex === activeTab && entry.owner.jobView === id && entry.owner.jobViewKind === "worker") {
    exitJobView(entry.owner);
    return;
  }
  if (ownerIndex !== activeTab) switchTab(ownerIndex);
  entry.owner.jobView = id;
  entry.owner.jobViewKind = "worker";
  entry.owner.scrollOffset = 0;
  drawNow();
}

/** The user closed a worker tab: ask it to stop, and report honestly if it is busy. */
export function killWorkerJob(id: number): void {
  const entry = workerJobs.get(id);
  if (!entry) return;
  workerJobs.delete(id);
  if (entry.owner.jobView === id && entry.owner.jobViewKind === "worker") {
    entry.owner.jobView = null;
    entry.owner.jobViewKind = "shell";
  }
  if (entry.worker.done) {
    info(`Closed worker ${id}.`);
    drawNow();
    return;
  }
  entry.worker.killed = true;
  entry.worker.cancel();
  info(`Stopped worker ${id}. The delegation still waits for its report; the tool returns what the worker managed to read.`);
  drawNow();
}

/**
 * Inject everything the user queued (and any finished background shell
 * output) into the running conversation at a step boundary: after a
 * completed tool round, or instead of ending the turn on a plain reply.
 * The model sees them on the next API call rather than after the turn.
 * Returns true when something was injected.
 */
export function drainQueueIntoContext(st: AppState = state, shellOnly = false): boolean {
  let injected = false;
  // Background shell results land first: they are context the model asked
  // for, not the user's next instruction, and they arrived before anything
  // currently in the user queue.
  for (const message of st.pendingShell.splice(0, st.pendingShell.length)) {
    addEntry(shellNoticeEntry(message), st);
    st.messages.push({ role: "user", content: message });
    logAction("queue_injected", { message: redactSecrets(message, config), source: "shell" });
    debugCall(config, "queue", "inject", {
      message: redactSecrets(message, config),
      source: "shell",
    });
    injected = true;
  }
  if (!shellOnly) {
    for (const message of st.queue.splice(0, st.queue.length)) {
      addEntry(isShellNotice(message) ? shellNoticeEntry(message) : { kind: "user", text: message }, st);
      st.messages.push({ role: "user", content: message });
      logAction("queue_injected", { message: redactSecrets(message, config) });
      debugCall(config, "queue", "inject", {
        message: redactSecrets(message, config),
      });
      injected = true;
    }
  }
  if (!injected) return false;
  st.suggestions = null;
  drawNow();
  return true;
}

/**
 * A shell command outlived the foreground grace: deliver its output when it
 * lands. While the app is busy the output waits in the tab's pending-shell
 * list (injected into the context at the next step boundary, kept out of the
 * user queue); when idle it starts a fresh turn.
 */
/**
 * Apply a new zoom/center to the open image popup. The full-fit decode (always
 * cached while the popup is open) supplies the original dimensions; the crop
 * is re-decoded at the popup's pixel budget so zooming shows real detail.
 */
export function adjustPopupView(zoom: number, cx?: number, cy?: number): void {
  const p = state.imagePopup;
  if (!p) return;
  const { pw, ph } = popupBudget();
  const full = peekImage(p.path, pw, ph);
  if (!full) return;
  const view = imageCropFor(
    full.origW,
    full.origH,
    zoom,
    cx ?? (p.cx || full.origW / 2),
    cy ?? (p.cy || full.origH / 2),
  );
  p.zoom = Math.min(32, Math.max(1, zoom));
  p.cx = view.cx;
  p.cy = view.cy;
  p.crop = p.zoom > 1 ? { x: view.x, y: view.y, w: view.w, h: view.h } : null;
  if (p.crop) void loadImage(p.path, pw, ph, p.crop).then(() => drawNow());
  drawNow();
}

/**
 * Send the image popup's current view to the model: the crop on screen is
 * re-encoded at full vision resolution and arrives as a fresh user message
 * with the picture attached — the model's magnifying glass, so zooming in
 * the TUI helps it too, not just the user.
 */
export function sendPopupViewToModel(): void {
  const p = state.imagePopup;
  if (!p) return;
  const st = state;
  if (st.streaming) {
    info("The model is busy — send the view again when the turn ends.");
    return;
  }
  if (!config.imageVision) {
    info("Image vision is off — enable it in the config menu to share views.");
    return;
  }
  const { pw, ph } = popupBudget();
  const full = peekImage(p.path, pw, ph);
  const zoomPct = Math.round(p.zoom * 100);
  const crop = p.crop;
  const where = crop
    ? `a ${crop.w}x${crop.h}px crop at (${crop.x},${crop.y}) of ${full ? `${full.origW}x${full.origH}` : "the full image"}, zoom ${zoomPct}%`
    : `the full picture, zoom ${zoomPct}%`;
  const text = `[image detail: ${p.path} — ${where} of the same file. The picture is attached: describe the details visible in this region.]`;
  void loadVisionImage(p.path, VISION_DETAIL_SIDE, crop ?? null)
    .then((url) => {
      if (!url) {
        info("Could not encode this view for the model.");
        return;
      }
      addEntry({ kind: "user", text: `detail view: ${p.path} · ${where}` }, st);
      st.messages.push({ role: "user", content: text, images: [url] });
      st.tokensUsed = estimateContextTokens(st.messages);
      saveCurrentSession(st);
      drawNow();
      markUserPromptStarted();
      void runTurn(st);
    })
    .catch(() => info("Could not encode this view for the model."));
}

/** Open a file with the OS default handler (full-resolution image viewing). */
export function openImageExternally(path: string): void {
  try {
    const launcher =
      process.platform === "win32"
        ? ["cmd", "/c", "start", ""]
        : process.platform === "darwin"
          ? ["open"]
          : ["xdg-open"];
    Bun.spawn([...launcher, path], { stdout: "ignore", stderr: "ignore" });
    info("Opened in the system viewer.");
  } catch (error) {
    info(`Could not open image: ${(error as Error).message}`);
  }
}

export function onShellBackgrounded(job: ShellJob, owner: AppState = state): void {
  shellJobs.set(job.id, { job, owner, inspected: false });
  drawNow();
  void job.finished.then(() => {
    const entry = shellJobs.get(job.id);
    // A finished subtask normally stays open (still listed in the header and
    // the monitor strip, elapsed time frozen) until the user closes its tab —
    // unless nobody ever opened it to inspect: then the result landing in the
    // conversation is the end of its usefulness and the tab retires itself.
    // Only a job the user already killed leaves the map early.
    const retire = !!entry && !entry.inspected;
    if (job.killed) {
      shellJobs.delete(job.id);
      drawNow();
      return;
    }
    const text = `[shell ${job.id} finished: ${job.command}]\n${job.result}`;
    if (owner.streaming || owner.compacting) {
      // Not the user's words: park it out of the user queue and inject it
      // into the context at the next step boundary instead.
      owner.pendingShell.push(text);
      logAction("shell_result_pending", {
        prompt: redactSecrets(text, config),
        pending: owner.pendingShell.length,
        source: "shell",
      });
    } else {
      submitPrompt(text, owner);
    }
    if (retire) {
      shellJobs.delete(job.id);
      if (owner.jobView === job.id && owner.jobViewKind === "shell") owner.jobView = null;
    }
    drawNow();
  });
}

/** Background jobs still running (finished ones keep their tab, not the spinner). */
export function runningShellJobCount(): number {
  let n = 0;
  for (const { job } of shellJobs.values()) if (!job.done) n += 1;
  return n;
}

/**
 * Click on a shell subtask tab's body: open the job's own output pane. The
 * pane belongs to the owning session (the tab switches there first), so Esc
 * or clicking a session tab returns to the conversation. Clicking also marks
 * the job inspected: a subtask the user watched keeps its tab after the
 * result lands, instead of retiring with the others.
 */
export function focusShellTab(id: number): void {
  const entry = shellJobs.get(id);
  if (!entry) return;
  const ownerIndex = tabs.indexOf(entry.owner);
  if (ownerIndex < 0) return;
  entry.inspected = true;
  // A shell pane and the stats window are alternative views of one session.
  entry.owner.statsPopup = false;
  entry.owner.sessionView = "chat";
  // Clicking the subtask that is already on screen closes the pane again.
  if (ownerIndex === activeTab && entry.owner.jobView === id && entry.owner.jobViewKind === "shell") {
    exitJobView(entry.owner);
    return;
  }
  if (ownerIndex !== activeTab) switchTab(ownerIndex);
  entry.owner.jobView = id;
  entry.owner.jobViewKind = "shell";
  entry.owner.scrollOffset = 0;
  drawNow();
}

/** Leave the shell output pane: back to the owning session's conversation. */
export function exitJobView(st: AppState = state): boolean {
  if (st.jobView === null) return false;
  st.jobView = null;
  st.jobViewKind = "shell";
  st.scrollOffset = 0;
  drawNow();
  return true;
}

/**
 * The strip's "clear completed" chip: drop every finished subtask of this
 * tab in one click. Their results are already in the conversation, so the
 * strip lines and header tabs are pure clutter by then; running jobs stay
 * (they are killed one by one with their own ×, never swept).
 */
export function clearCompletedJobs(st: AppState = state): void {
  let n = 0;
  for (const [id, entry] of shellJobs) {
    if (entry.owner !== st || !entry.job.done) continue;
    shellJobs.delete(id);
    if (st.jobView === id && st.jobViewKind === "shell") st.jobView = null;
    n += 1;
  }
  if (n) info(`Cleared ${n} completed shell${n === 1 ? "" : "s"}.`);
  drawNow();
}

/** The user closed a subtask tab: terminate a running process, drop the tab. */
export function killShellJob(id: number): void {
  const entry = shellJobs.get(id);
  if (!entry) return;
  shellJobs.delete(id);
  if (entry.owner.jobView === id && entry.owner.jobViewKind === "shell") entry.owner.jobView = null;
  if (entry.job.done) {
    info(`Closed shell ${id}.`);
    drawNow();
    return;
  }
  entry.job.kill();
  info(`Stopped shell ${id}.`);
  drawNow();
}

export function processQueue(st: AppState = state): void {
  if (st.queue.length === 0) return;
  // A declined served-model gate holds the queue: queued prompts wait
  // until the user acknowledges the engine change with a live prompt.
  if (st.modelPause !== null) return;
  const next = st.queue.shift()!;
  st.scrollOffset = 0;
  logAction("queue_processed", {
    message: redactSecrets(next, config),
    pending: st.queue.length,
  });
  debugCall(config, "queue", "process", {
    message: redactSecrets(next, config),
    pending: st.queue.length,
  });
  submitPrompt(next, st);
}

export function parseToolArguments(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>;
      const keys = Object.keys(obj);
      if (keys.length === 1 && keys[0] === "incomplete_arguments" && typeof obj.incomplete_arguments === "string") {
        const inner = obj.incomplete_arguments;
        if (!inner || inner.trim() === "") return {};
        try {
          const unwrapped = JSON.parse(inner);
          if (unwrapped && typeof unwrapped === "object" && !Array.isArray(unwrapped)) {
            return unwrapped as Record<string, unknown>;
          }
          return {};
        } catch {
          return {};
        }
      }
      return obj;
    }
    return {};
  } catch {
    return {};
  }
}

// --- shell approval: protected processes ---------------------------------------
// Auto mode runs everything except genuinely destructive commands, but a kill
// must never silently take out cucode itself or the local inference server it
// is talking to; those PIDs still confirm.
export let inferencePidCache: { port: number; pid: number | null; at: number } | null = null;

export function inferenceServerPid(cfg: Config): number | null {
  try {
    const url = new URL(cfg.providerUrl);
    const host = url.hostname;
    if (host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]" && host !== "::1") return null;
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    if (!Number.isFinite(port) || port <= 0) return null;
    const now = Date.now();
    if (inferencePidCache && inferencePidCache.port === port && now - inferencePidCache.at < 5000) {
      return inferencePidCache.pid;
    }
    const pid = findListeningPid(port);
    inferencePidCache = { port, pid, at: now };
    return pid;
  } catch {
    return null;
  }
}

export function protectedShellTargets(cfg: Config, command: string): ProtectedTargets {
  // Every live cucode instance, not just this one: a kill aimed at a leftover
  // smoke-test bun must never silently take out the session in another window.
  const pids = liveInstancePids();
  const names = new Set<string>();
  const selfName = (process.execPath ?? "").split(/[\\/]/).pop()?.toLowerCase();
  if (selfName) names.add(selfName);
  // Anything cucode started is fair game, including its own leftover children.
  const targets: ProtectedTargets = { pids, names, spawned: spawnedPids() };
  if (KILL_VERB_RE.test(command)) {
    const pid = inferenceServerPid(cfg);
    if (pid) {
      pids.add(pid);
      // Even if a shell command started this server, killing it out from under
      // a live session is not housekeeping: never treat it as our own child.
      targets.spawned?.delete(pid);
    }
    // A tree kill (/T) also reaches our parents; resolving the chain costs a
    // process-table probe, so only pay it when the command actually asks for T.
    if (isTreeKillCommand(command)) targets.ancestors = new Set(ancestorChain(process.pid));
  }
  return targets;
}

export function askConfirmation(
  st: AppState,
  prompt: string,
  opts?: { enterYes?: boolean },
): Promise<boolean> {
  return new Promise((resolve) => {
    st.confirm = {
      prompt: stripControls(prompt),
      resolve,
      ...(opts?.enterYes ? { enterYes: true } : {}),
    };
    drawNow();
  });
}

/**
 * The ask_user tool's pause: put a concrete choice to the person and wait.
 * Resolves with the picked row, the text the person typed while the box was
 * open, or null when Esc closed it - the executor turns each into words, and a
 * dismissal also ends the turn (see the askUserDismissed check in runTurn), so
 * the model never continues past a closed box. Keys and rendering live in
 * dispatch.ts / ui.ts.
 */
export function askUserQuestion(
  st: AppState,
  question: string,
  options: string[],
): Promise<string | null> {
  return new Promise((resolve) => {
    st.askUser = { question: stripControls(question), options, index: 0, resolve };
    drawNow();
  });
}

/**
 * The workspace boundary ask. cucode was called for one folder, and inside it
 * the model acts freely; a write that would land outside that folder stops
 * here until the user says otherwise. `y` allows this call, `a` allows it and
 * every later write into the same directory for as long as the tab lives, and
 * `n`/Esc refuses, which hands the model a refusal it can act on.
 */
export function askOutsideWrite(
  st: AppState,
  cwd: string,
  req: { tool: string; path: string; how: string; others: number },
): Promise<OutsideAnswer> {
  const where = displayPath(cwd, req.path);
  const more = req.others > 0 ? ` (+${req.others} more outside)` : "";
  return new Promise((resolveAnswer) => {
    let always = false;
    st.confirm = {
      prompt:
        `${req.tool} wants to write OUTSIDE the workspace: ${where} ` +
        `[${req.how}]${more}`,
      choices: " [y] once · [a] always this folder · [N] deny ",
      onAlways: () => {
        always = true;
      },
      resolve: (approved) =>
        resolveAnswer(approved ? (always ? "always" : "once") : "deny"),
    };
    drawNow();
  });
}

/**
 * A tool round runs its calls in parallel, but the confirm surface holds one
 * question at a time: two boundary asks at once would overwrite each other and
 * strand a promise. Boundary questions therefore queue behind each other.
 */
let outsideAskQueue: Promise<unknown> = Promise.resolve();
function queueOutsideAsk<T>(ask: () => Promise<T>): Promise<T> {
  const running = outsideAskQueue.then(ask, ask);
  outsideAskQueue = running.then(
    () => undefined,
    () => undefined,
  );
  return running;
}

/** The permission source runTool uses for this tab. */
export function outsidePolicyFor(st: AppState): OutsidePolicy {
  const cwd = process.cwd();
  return {
    // Same array reference throughout the tab's life, so an "always" answer is
    // visible to the calls that follow it in the same tool round.
    grants: st.outsideGrants,
    ask: (req) => queueOutsideAsk(() => askOutsideWrite(st, cwd, req)),
    grant: (dir) => {
      if (st.outsideGrants.includes(dir)) return;
      st.outsideGrants.push(dir);
      logAction("outside_grant", { dir: displayPath(cwd, dir) });
      // Say why the next writes there arrive without a question: an
      // unannounced approval reads like the boundary quietly stopped working.
      chatNote(
        `writes to ${displayPath(cwd, dir)} approved for this tab ` +
          "(/outside forget takes it back)",
        st,
      );
    },
  };
}

/**
 * Reads outside the folder are free but not invisible: the first time a tab
 * reads in a new outside directory, one chat line says so. Null when there is
 * nothing to report (inside path, already announced, or /outside allow).
 */
export function outsideReadNotice(
  st: AppState,
  cwd: string,
  rawPath: string,
): string | null {
  if (config.allowOutsideWorkspace) return null;
  const abs = resolvePath(cwd, rawPath);
  if (!isOutside(cwd, abs)) return null;
  const dir = grantDirFor(abs);
  if (st.outsideNoticed.includes(dir)) return null;
  st.outsideNoticed.push(dir);
  return (
    `reading outside the workspace: ${displayPath(cwd, abs)} ` +
    "(reads are free; writes there still ask)"
  );
}

/**
 * Ask which model the provider actually serves and, when it disagrees with
 * the configured id, block the turn on that fact. A local engine behind the
 * same URL can be swapped between turns (a strata/llama-server restart
 * lands a different GGUF on the same port) and the request log keeps
 * naming the old model, which is how the second tetris attempt ran a whole
 * hour of work through an invisible engine. The prompt is n/Y: bare Enter
 * or y continues on the new engine, n/Esc pauses the tab and its queue
 * until the user sends the next prompt. A provider that lists no models
 * (remote APIs) keeps the previous silent behavior.
 */
export async function gateServedModel(st: AppState): Promise<boolean> {
  const probedUrl = config.providerUrl;
  let name: string | null = null;
  try {
    name = await detectProviderModel(probedUrl);
  } catch {
    name = null;
  }
  if (config.providerUrl !== probedUrl) return true;
  if (!name) {
    st.modelPause = null;
    return true;
  }
  const current = config.model.trim();
  if (!current || current === DEFAULT_MODEL) {
    // A fresh install adopts whatever is served, as before.
    await startModelDetection();
    return true;
  }
  if (name === current) {
    st.modelPause = null;
    return true;
  }
  debugCall(config, "api", "model_mismatch", { served: name, configured: current });
  if (await askConfirmation(st, `Provider now serves "${name}" but cucode requests "${current}" - continue`, { enterYes: true })) {
    st.modelPause = null;
    // Continuing IS the decision: adopt the served id as the saved default so
    // the mismatch question does not return on every subsequent prompt.
    debugCall(config, "api", "model_adopted", { from: current, to: name, source: "gate" });
    config.model = name;
    const gateProfile = profileForModel(name);
    if (applyProfile(config, gateProfile)) {
      saveConfig(config);
      applySystemPrompt(st, true);
      info(gateProfile ? `Model profile "${gateProfile.id}" matches the served engine; its knobs and guidance are active.` : "No model profile matches the served engine.");
    }
    info(`Served engine "${name}" adopted and saved as the default model.`);
    return true;
  }
  st.modelPause = name;
  st.resumePending = true;
  info(`Paused: served model is "${name}". Run /model to adopt it (or restart the engine), then send a prompt to resume.`);
  return false;
}

export async function runTurn(st: AppState = state): Promise<void> {
  if (st.streaming) return;
  st.resumePending = false;
  st.resumeAfterTurn = false;

  // Served-model gate: continue or pause (n/Y) before spending a turn on
  // an engine that is not the one this session was configured against.
  if (!(await gateServedModel(st))) return;

  // Per-turn shadows: entries, transcript bumps, notes, and the append-only
  // step log all target THIS tab, even after the user switches away.
  const pendingStepEntries: Entry[] = [];
  const flushStepEntries = (): void => {
    // Flushed entries are final: a partial tool box stays collapsed but stops
    // being treated as still streaming/generating.
    for (const entry of pendingStepEntries) delete entry.streaming;
    appendSessionEntries(st.session.id, pendingStepEntries);
    pendingStepEntries.length = 0;
    st.evictFloor = 0;
  };
  const addEntry = (entry: Entry): void => {
    if (entry.t === undefined) entry.t = Date.now();
    st.entries.push(entry);
    appendSessionEntry(st.session.id, entry);
    st.entriesRev += 1;
  };
  const bumpTranscript = (): void => {
    st.entriesRev += 1;
  };
  const chatNote = (text: string): void => {
    addEntry({ kind: "info", text });
    drawNow();
  };

  /** Automatic compaction gate: fires when the guarded context passes the
   * trigger, once per turn (a failed summarizer is not retried per step).
   * Used before each provider request and again at turn end, because a final
   * answer can push the context past the trigger with no request following it. */
  const autoCompact = async (signal?: AbortSignal): Promise<void> => {
    const compaction = pluginCompaction();
    if (!compaction || st.compactFailedAt || st.compacting) return;
    const triggerTokens = compaction.triggerTokens(config);
    if (compaction.contextTokensGuard(st) <= triggerTokens) return;
    const before = compaction.contextTokensGuard(st);
    saveCompactSnapshot(st);
    const surface = surfaceFor(st.cucodeMode);
    st.compacting = true;
    try {
      const outcome = await compaction.compactMessages(
        st.messages,
        config,
        surface?.chatMode ?? false,
        st.persona ?? undefined,
        surface?.compaction?.(st, config),
        signal,
        // The same tool set the live thread sends, so the notes request rides
        // the conversation the engine parked instead of opening a second one.
        { tools: allToolDefinitions(st.mode, st.cucodeMode) },
      );
      st.messages = outcome.messages;
      st.enginePrompt = undefined;
      if (outcome.failure) st.compactFailedAt = Date.now();
      memoryReinjectAfterCompact(st);
      st.tokensUsed = estimateContextTokens(st.messages);
      logAction("compact_triggered", {
        before,
        after: st.tokensUsed,
        triggerTokens,
        dropped: outcome.dropped,
        failure: outcome.failure || undefined,
      });
      debugCall(config, "compaction", "triggered", {
        before,
        after: st.tokensUsed,
        triggerTokens,
        dropped: outcome.dropped,
      });
      showCompactionSummary(st, outcome.summary);
      invokePluginHook("compaction", { state: st, outcome });
      chatNote(compaction.report(before, st.tokensUsed, outcome));
    } catch (error) {
      const message = (error as Error)?.message || String(error);
      logAction("compact_error", { message });
      debugCall(config, "compaction", "error", { message });
    } finally {
      st.compacting = false;
    }
  };

  st.streaming = true;
  // Deferred startup detection runs only at the very start of the conversation,
  // in front of the first message sent to the provider. It is not run at turn
  // end: probes there would displace the parked KV cache the title request uses.
  await startDeferredStartupDetection();
  st.escPending = false;
  st.firstTokenAt = null;
  st.outputTokens = 0;
  st.speed = null;
  st.speedLive = null;
  st.prefillSpeed = null;
  st.stepIndex = 0;
  st.requestStartAt = null;
  // A summarizer that failed last turn gets another chance this turn (and only
  // one: the guard inside the step loop stops it being retried per step).
  st.compactFailedAt = 0;
  armSpeedTargets(st);

  startSpeedWorker();

  logAction("turn_start", {
    messages: st.messages.length,
    tokens: estimateContextTokens(st.messages),
  });
  debugCall(config, "turn", "start", {
    messages: st.messages.length,
    tokens: estimateContextTokens(st.messages),
  });
  await invokePluginHookAsync("turnStart", { state: st, mode: st.mode, cucodeMode: st.cucodeMode });

  const controller = new AbortController();
  st.abort = controller;
  const toolHookContext = (name: string, rawArguments: string, callId: string) => ({
    name,
    tool: name,
    rawArguments,
    args: parseToolArguments(rawArguments),
    config,
    cwd: process.cwd(),
    state: st,
    mode: st.mode,
    cucodeMode: st.cucodeMode,
    signal: controller.signal,
    callId,
  });
  const repeatCounts = new Map<string, number>();
  let steps = 0;
  let toolCallCount = 0;
  let stopReason = "";
  let finishStatus: "attempt" | "accepted" | "cancelled" | "timeout" = "accepted";
  // One free retry per turn for a reply that carries neither prose nor tool
  // calls (see the empty-reply guard in the no-tool-calls branch).
  let emptyReplies = 0;

  drawNow();

  try {
    // maxSteps 0 means unlimited: the loop only ends when the model stops
    // calling tools, the context guardrails bite, or the user interrupts.
    while (config.maxSteps <= 0 || steps < config.maxSteps) {
      await autoCompact(controller.signal);

      const reasoningEntry: Entry = { kind: "reasoning", text: "", t: Date.now() };
      const assistantEntry: Entry = { kind: "assistant", text: "", t: Date.now() };
      pendingStepEntries.length = 0;
      // Chat mode keeps a persona's monologue off the screen: the answer arrives
      // as the person speaking, not as a machine showing its work.
      if (reasoningVisibleFor(st.cucodeMode, config.showReasoning, config.chatShowReasoning)) {
        st.entries.push(reasoningEntry);
        pendingStepEntries.push(reasoningEntry);
      }
      st.entries.push(assistantEntry);
      pendingStepEntries.push(assistantEntry);
      // Eviction must not touch this step's entries until they are logged.
      st.evictFloor = st.entries.length - pendingStepEntries.length;
      bumpTranscript();

      // Tool calls are visible while the provider is still writing them. These
      // entries stay in the pending step list, so an aborted or failed stream
      // keeps its partial call; a completed stream replaces them with the
      // final parsed call entries before anything is appended to the log.
      const liveToolEntries = new Map<string, Entry>();
      let liveDraftEntry: Entry | null = null;
      let liveDraftText = "";
      const makeLiveToolEntry = (): Entry => {
        // Partial call output renders as a collapsed scrolling box just like a
        // completed call box, so streamed arguments stay capped at ten rows
        // instead of flooding the transcript while the model writes them.
        const entry: Entry = {
          kind: "tool",
          text: "",
          t: Date.now(),
          fileRead: true,
          collapsed: true,
          toolName: "tool",
          streaming: true,
          boxScroll: Number.MAX_SAFE_INTEGER,
        };
        st.entries.push(entry);
        pendingStepEntries.push(entry);
        return entry;
      };
      const showLiveToolCall = (chunk: string, call?: ToolCall, index?: number): void => {
        let entry: Entry;
        if (call) {
          const key = `native:${index ?? call.id}`;
          entry = liveToolEntries.get(key) ?? makeLiveToolEntry();
          liveToolEntries.set(key, entry);
          const name = call.function.name || "tool";
          const args = call.function.arguments || "";
          entry.toolName = name;
          entry.text = `${formatToolCall(name, redactSecrets(args, config))}…`;
          entry.memoryOp = MEMORY_TOOLS.has(name) || undefined;
        } else {
          if (!liveDraftEntry) liveDraftEntry = makeLiveToolEntry();
          liveDraftText += chunk;
          liveDraftEntry.toolName = "tool";
          liveDraftEntry.text = `tool call\n${liveDraftText}`;
          entry = liveDraftEntry;
        }
        bumpTranscript();
        requestRender();
      };
      const discardLiveToolEntries = (): void => {
        const live = new Set<Entry>(liveToolEntries.values());
        if (liveDraftEntry) live.add(liveDraftEntry);
        if (!live.size) return;
        st.entries = st.entries.filter((entry) => !live.has(entry));
        for (let i = pendingStepEntries.length - 1; i >= 0; i -= 1) {
          if (live.has(pendingStepEntries[i])) pendingStepEntries.splice(i, 1);
        }
        bumpTranscript();
      };
      const resetLiveToolEntries = (): void => {
        discardLiveToolEntries();
        liveToolEntries.clear();
        liveDraftEntry = null;
        liveDraftText = "";
      };

      debugCall(config, "api", "request", {
        provider: config.providerUrl,
        model: config.model,
        messages: st.messages.length,
        tools: allToolDefinitions(st.mode, st.cucodeMode).length,
      });

      // Snapshot the request size so the status bar's ctx readout can grow
      // live with the streamed answer (prompt + generated tokens) instead of
      // freezing until the turn's usage report lands.
      st.promptTokens = estimateContextTokens(st.messages);
      st.tokensUsed = st.promptTokens;
      // Ground truth for the token math: the size of this exact request, so
      // the provider's reported prompt_tokens can be attributed to it and
      // the next step's guard starts from a measured number, not an estimate.
      const requestMessageCount = st.messages.length;
      const requestEstimate = st.promptTokens;
      // Speed is measured per provider request (that is what the engine's
      // own numbers cover too): new step, new clock and token counter. The
      // session totals accumulate separately, in foldRequestSpeed.
      st.stepIndex += 1;
      st.firstTokenAt = null;
      st.outputTokens = 0;
      st.speedCommitted = false;
      st.speedFromEngine = false;
      st.requestStartAt = performance.now();
      // A context-overflow rejection is recoverable: the provider says by how
      // much the request missed the window, so drop the oldest whole turns,
      // recalibrate, and re-issue the request instead of killing the turn.
      let result: Awaited<ReturnType<typeof streamChat>>;
      for (let fit = 0; ; fit += 1) {
      try {
      result = await streamChat({
        config,
        messages: st.messages,
        tools: allToolDefinitions(st.mode, st.cucodeMode),
        chatMode: surfaceFor(st.cucodeMode)?.chatMode ?? false,
        signal: controller.signal,
        onNotice: (message) => info(message),
        onContent: (chunk) => {
          assistantEntry.text += chunk;
          st.outputTokens += estimateTokens(chunk);
          st.tokensUsed = st.promptTokens + st.outputTokens;
          if (st.firstTokenAt === null) st.firstTokenAt = performance.now();
          postSpeedSample(false, st);
          bumpTranscript();
          requestRender();
        },
        onReasoning: (chunk) => {
          reasoningEntry.text += chunk;
          // Reasoning tokens are generated too: count them for the live ctx
          // figure and the interim tok/s samples.
          st.outputTokens += estimateTokens(chunk);
          st.tokensUsed = st.promptTokens + st.outputTokens;
          if (st.firstTokenAt === null) st.firstTokenAt = performance.now();
          postSpeedSample(false, st);
          bumpTranscript();
          requestRender();
        },
        onToolCall: (chunk, call, index) => {
          // A tool call is generated output like any other: the DSML draft
          // never reaches onContent (the filter hides it) and native
          // tool_calls deltas carry no content at all, so without this the
          // live tok/s and ctx readouts sat frozen for the whole stretch of
          // the stream where the model was writing the call.
          st.outputTokens += estimateTokens(chunk);
          st.tokensUsed = st.promptTokens + st.outputTokens;
          if (st.firstTokenAt === null) st.firstTokenAt = performance.now();
          postSpeedSample(false, st);
          showLiveToolCall(chunk, call, index);
        },
      });
      break;
      } catch (error) {
        const overflow = parseContextOverflow((error as Error).message);
        if (!overflow || fit >= 2 || controller.signal.aborted) throw error;
        resetLiveToolEntries();
        st.messages = fitMessagesToWindow(st.messages, overflow, requestEstimate, config.maxContext);
        st.enginePrompt = undefined;
        st.tokensUsed = estimateContextTokens(st.messages);
        debugCall(config, "compaction", "overflow_fit", {
          attempt: fit + 1,
          cap: overflow.cap,
          prompt: overflow.prompt,
          messagesAfter: st.messages.length,
          tokensAfter: st.tokensUsed,
        });
        info("Context overflow: dropped the oldest turns to fit the provider window; retrying the request.");
      }
      }

      // Wall time covers the whole provider request, including prefill and
      // streaming, rather than only the engine's decode timing. Capture it
      // before response post-processing so local UI work is not included.
      if (st.requestStartAt !== null && !result.abortedByUser) {
        recordWallTime({
          providerUrl: config.providerUrl,
          model: config.model,
          wallMs: performance.now() - st.requestStartAt,
        });
      }

      debugCall(config, "api", "response", {
        contentLength: result.content.length,
        reasoningLength: result.reasoning.length,
        toolCalls: result.toolCalls.length,
        usage: result.usage,
        dsmlTags: result.dsmlTags,
        loopAborted: result.loopAborted,
        finishReason: result.finishReason,
        attempt: result.attempt,
      });

      // A completed, non-aborted response has authoritative parsed calls.
      // Remove the provisional entries before flushing the step log; the
      // normal executor below will create the final call boxes once.
      if (!result.abortedByUser) discardLiveToolEntries();
      assistantEntry.text = redactSecrets(result.content, config);
      reasoningEntry.text = redactSecrets(result.reasoning, config);
      flushStepEntries();

      if (result.dsmlTags > 0) {
        info(`Tool-call markup leaked into model text; stripped ${result.dsmlTags} fragment(s).`);
      }

      if (result.loopAborted === "repetition") {
        info(
          (result.attempt ?? 1) > 1
            ? "Repetition loop detected again after one nudge-retry; keeping the partial answer."
            : "Repetition loop detected; generation stopped.",
        );
      } else if (result.loopAborted === "reasoning_cap") {
        info(
          (result.attempt ?? 1) > 1
            ? `Thinking budget (${config.maxReasoningChars.toLocaleString("en-US")} chars) exceeded again after one nudge-retry; keeping the partial answer.`
            : `Thinking budget (${config.maxReasoningChars.toLocaleString("en-US")} chars) exceeded; generation stopped.`,
        );
      }

      const usageTotal = result.usage?.total_tokens;

      // Close the request's measurement window: the final sample flushes the
      // worker with the exact completion count when the provider reports one,
      // then the request is folded into the session totals (the status bar's
      // avg figure is a session statistic, not a per-request one).
      const finalTokens = result.usage?.completion_tokens ?? st.outputTokens;
      if (st.firstTokenAt !== null) postSpeedSample(true, st, finalTokens);
      foldRequestSpeed(st, finalTokens, result.timings, result.firstDeltaAt);

      // The reasoning channel rides the wire in its own field, verbatim. Folding
      // a trimmed copy into `content` re-tokenizes it as prose, so the engine can
      // no longer match the checkpoint it parked at the end of that reply and has
      // to re-read the whole reply on the next request.
      const reasoning = result.reasoning.trim();

      if (result.content || result.toolCalls.length || reasoning) {
        const abortedTail = result.abortedByUser
          ? "\n\n[generation interrupted by user - the text above is partial, and no tool call from this response was executed]"
          : "";
        st.messages.push({
          role: "assistant",
          content: result.content + abortedTail,
          reasoning_content: reasoning || undefined,
          // The executor received the raw draft (invalid JSON becomes a local
          // tool error the model can see); the stored history copy gets the wire
          // repair, so the session file and every later replay stay parseable.
          tool_calls: result.abortedByUser
            ? undefined
            : result.toolCalls.length
              ? sanitizeWireToolCalls(result.toolCalls)
              : undefined,
        });
        invokePluginHook("assistantReply", { state: st, content: result.content });
      }

      if (result.abortedByUser) {
        debugCall(config, "turn", "partial_committed", {
          outputTokens: st.outputTokens,
          contentChars: result.content.length,
          droppedToolCalls: result.toolCalls.length,
        });
        info("Interrupted generation kept in the conversation as a partial turn.");
        if (drainQueueIntoContext(st)) {
          st.resumePending = false;
          st.resumeAfterTurn = false;
          steps += 1;
          continue;
        }
        st.resumePending = true;
        break;
      }

      if (usageTotal !== undefined) st.tokensUsed = usageTotal;
      else st.tokensUsed = estimateContextTokens(st.messages);

      // Attribute the exact reported prompt size to the request that produced
      // it, so the next steps' compaction gate measures from ground truth
      // instead of the character estimate.
      const reportedPrompt = result.usage?.prompt_tokens;
      st.enginePrompt =
        reportedPrompt !== undefined && reportedPrompt > 0
          ? { tokens: reportedPrompt, messages: requestMessageCount }
          : undefined;

      // Prefer the engine's own measurements over our estimates: llama.cpp
      // reports exact prefill/decode speeds in the final chunk's timings.
      if (result.timings?.predictedPerSecond) {
        st.speed = result.timings.predictedPerSecond;
        st.speedFromEngine = true;
      }
      const ttftMs =
        st.firstTokenAt !== null && st.requestStartAt !== null
          ? st.firstTokenAt - st.requestStartAt
          : null;
      st.prefillSpeed =
        result.timings?.promptPerSecond ??
        (result.usage?.prompt_tokens !== undefined && ttftMs && ttftMs > 0
          ? (result.usage.prompt_tokens / ttftMs) * 1000
          : null);

      // Feed the ctx stats popup: engine timings when the provider reports
      // them, our own measurements otherwise. The cache share rides in
      // whatever shape the provider chose to send it.
      {
        const u = result.usage;
        const cachedToks =
          u?.prompt_tokens_details?.cached_tokens ?? u?.prompt_cache_tokens ?? null;
        const decodeMs =
          result.timings?.predictedMs ??
          (st.firstTokenAt !== null ? performance.now() - st.firstTokenAt : null);
        appendTurnSample(st, {
          at: Date.now(),
          promptTokens: u?.prompt_tokens ?? null,
          completionTokens: u?.completion_tokens ?? finalTokens,
          promptMs: result.timings?.promptMs ?? ttftMs,
          decodeMs,
          ttftMs,
          prefillTps: st.prefillSpeed,
          decodeTps: result.timings?.predictedPerSecond ?? st.speed,
          cacheHit:
            u?.prompt_cache_hit_ratio ??
            (u?.prompt_tokens && cachedToks != null && cachedToks > 0
              ? Math.min(1, cachedToks / u.prompt_tokens)
              : null),
          cachedTokens: cachedToks,
        });
      }

      if (result.toolCalls.length === 0) {
        const parsed = parseSuggestions(result.content);
        st.suggestions = parsed.items.length ? { items: parsed.items, index: 0 } : null;
        if (parsed.items.length) {
          // The choices live in the popup; keep only the prose in the
          // transcript so the list is not shown twice.
          assistantEntry.text = redactSecrets(parsed.stripped, config);
          if (!assistantEntry.text.trim()) assistantEntry.hidden = true;
        }
        // Queued input keeps the turn alive: the model answers it right away
        // instead of waiting for a brand-new turn after the turn ends.
        if (drainQueueIntoContext(st)) {
          steps += 1;
          continue;
        }
        // A reply with neither prose nor tool calls is not an answer. Local
        // engines produce one when the stream is cut mid-thinking
        // (finish_reason "length" before the content channel opens) or when
        // the answer bleeds into the reasoning channel: ending the turn there
        // stops the work in silence, which reads as cucode freezing. Retry the
        // request once per turn, then name the stall and arm empty-Enter
        // resume so the next press continues from the context already on the
        // wire instead of the user having to type "resume" by hand.
        if (!result.loopAborted && !result.content.trim() && emptyReplies < 2) {
          emptyReplies += 1;
          if (emptyReplies < 2) {
            info("Model returned an empty reply; retrying the request once.");
            steps += 1;
            continue;
          }
        }
        if (result.loopAborted) {
          finishStatus = "cancelled";
          st.resumePending = true;
        } else if (emptyReplies >= 2) {
          stopReason =
            result.finishReason === "length"
              ? "Model hit the output cap before writing any text - Enter resumes."
              : "Model stopped with an empty reply - Enter resumes.";
        }
        finishStatus = "attempt";
        break;
      }

      let broke = false;

      // Handle one finished call: transcript box, logs, vision attach and
      // the tool message back to the model. Runs per call as results land,
      // so with parallel execution they arrive in completion order; each
      // message carries its own call id, so that order is safe.
      const finishToolCall = async (
        call: (typeof result.toolCalls)[number],
        args: string,
        rawOutput: string,
      ): Promise<void> => {
        const output = redactSecrets(rawOutput, config);
        logAction("tool_result", {
          name: call.function.name,
          outputLength: output.length,
          output: output.slice(0, 300),
        });
        debugCall(config, "tool", "result", {
          name: call.function.name,
          outputLength: output.length,
          output: output.slice(0, 300),
        });
        // Memories saved mid-session never enter the frozen prompt block
        // (prefix cache): the tool result already lands at the end of the
        // chat, and the id is recorded so compaction re-lands it there
        // after the summary rewrite instead of folding it into the block.
        if (call.function.name === "remember" && !output.startsWith("Tool error")) {
          const savedId = Number(/^Saved memory #(\d+)/.exec(output)?.[1] ?? "");
          const row = Number.isInteger(savedId) && savedId > 0 ? getMemory(savedId) : null;
          if (row) memorySavedThisSession(st, row, false);
          logAction("memory_change", { change: "tool_remember" });
          debugCall(config, "memory", "tool_remember", {});
        }
        const callPath = parseToolArguments(args).path;
        const callFilePath = typeof callPath === "string" ? callPath : undefined;
        // Reads outside the folder are free, but the user sees them once per new
        // directory: silent wandering into other projects is its own surprise.
        const outsideNote =
          call.function.name === "read_file" ||
          call.function.name === "glob" ||
          call.function.name === "grep"
            ? outsideReadNotice(st, process.cwd(), callFilePath ?? ".")
            : null;
        // Every tool result renders as a collapsed box (like read_file) that
        // the user expands/collapses with a left click.
        const resultImage =
          call.function.name === "read_file" && callFilePath && isImagePath(callFilePath)
            ? resolvePath(process.cwd(), callFilePath)
            : undefined;
        // Two-phase vision: a crop argument means the model is pulling a
        // high-res detail pass; otherwise the attach is the (optionally
        // low-res) overview. maxSide overrides the tier outright.
        const callArgs = call.function.name === "read_file" ? parseToolArguments(args) : null;
        const resultCrop = callArgs ? parseImageCrop(callArgs.crop) : null;
        const resultSide = callArgs ? parseVisionSide(callArgs.maxSide) : null;
        // File edits carry a structured diff: the box draws it merged or
        // side-by-side per config.diffMode, while the model message keeps the
        // full unified text.
        const diffSplit =
          call.function.name === "edit_file" || call.function.name === "write_file"
            ? splitDiffBlock(output)
            : null;
        if (outsideNote) addEntry({ kind: "info", text: outsideNote });
        addEntry({
          kind: "tool",
          text: diffSplit ? diffSplit.head : output,
          fileRead: true,
          toolName: call.function.name,
          filePath: callFilePath,
          imagePath: resultImage,
          diff: diffSplit ? diffSplit.rows : undefined,
          collapsed: true,
          memoryOp: MEMORY_TOOLS.has(call.function.name) || undefined,
        });
        // Image vision (default on): hand the picture itself to the model's
        // vision tower as an image_url part, scaled + JPEG-encoded and cached
        // per file version. The text summary stays in `content` either way.
        let visionImages: string[] | undefined;
        if (resultImage && config.imageVision) {
          const side =
            resultSide ??
            (resultCrop || !config.visionLowRes ? VISION_DETAIL_SIDE : config.visionOverviewPx);
          const url = await loadVisionImage(resultImage, side, resultCrop);
          if (url) visionImages = [url];
        }
        st.messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.function.name,
          content: output,
          ...(visionImages ? { images: visionImages } : {}),
        });
        // The result just entered the context: the ctx readout follows it
        // immediately, rather than freezing until the next request snapshot.
        st.tokensUsed = estimateContextTokens(st.messages);
        drawNow();
      };

      // Pass 1 (sequential): guardrails, call boxes and shell approvals —
      // confirmations stay one at a time. Everything that survives runs in
      // pass 2.
      const pending: { call: (typeof result.toolCalls)[number]; args: string }[] = [];
      for (const call of result.toolCalls) {
        if (config.maxToolCalls > 0 && toolCallCount >= config.maxToolCalls) {
          stopReason = `Stopped after ${config.maxToolCalls} tool calls.`;
          broke = true;
          break;
        }

        let args = call.function.arguments || "{}";
        const signature = `${call.function.name}\u0000${args}`;
        const currentRepeats = repeatCounts.get(signature) ?? 0;

        if (currentRepeats >= config.maxRepeatedCalls) {
          const shownArgs = redactSecrets(args, config);
          const notice = `Repeated tool call ${call.function.name}(${shownArgs}) already ran ${currentRepeats} times. Do not repeat it; continue the task with a different approach or final answer.`;
          addEntry({ kind: "info", text: notice });
          logAction("tool_repeat_notice", { name: call.function.name, repeats: currentRepeats });
          debugCall(config, "tool", "repeat_notice", {
            name: call.function.name,
            repeats: currentRepeats,
          });
          st.messages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.function.name,
            content: notice,
          });
          st.tokensUsed = estimateContextTokens(st.messages);
          drawNow();
          continue;
        }

        repeatCounts.set(signature, currentRepeats + 1);
        toolCallCount += 1;

        // Decision hooks run before shell approval and before any side effect.
        // The transformed arguments are what the execution pass receives.
        const prepared = await beforeToolCall(toolHookContext(call.function.name, args, call.id));
        if (prepared.refusal) {
          const refusalOutput = await afterToolResult(
            toolHookContext(call.function.name, prepared.rawArguments, call.id),
            prepared.refusal,
            new Error(prepared.refusal),
          );
          const output = redactSecrets(refusalOutput, config);
          logAction("tool_cancelled", { name: call.function.name, reason: "plugin" });
          addEntry({ kind: "tool", text: output });
          st.messages.push({
            role: "tool",
            tool_call_id: call.id,
            name: call.function.name,
            content: output,
          });
          st.tokensUsed = estimateContextTokens(st.messages);
          drawNow();
          continue;
        }
        args = prepared.rawArguments;

        const callText = formatToolCall(call.function.name, redactSecrets(args, config));
        const callPath = parseToolArguments(args).path;
        const callFilePath = typeof callPath === "string" ? callPath : undefined;
        const callAsBox = callText.split("\n").length > CALL_BOX_LINE_LIMIT;
        addEntry({
          kind: "tool",
          text: callText,
          fileRead: callAsBox || undefined,
          collapsed: callAsBox || undefined,
          toolName: callAsBox ? call.function.name : undefined,
          filePath: callFilePath,
          memoryOp: MEMORY_TOOLS.has(call.function.name) || undefined,
        });
        logAction("tool_call", {
          name: call.function.name,
          arguments: redactSecrets(args, config),
        });
        debugCall(config, "tool", "call", {
          name: call.function.name,
          arguments: redactSecrets(args, config),
        });

        if (call.function.name === "shell") {
          const parsedArgs = parseToolArguments(args);
          const command = String(parsedArgs.command ?? "");
          if (config.shellMode === "confirm" || isDangerousCommand(command, protectedShellTargets(config, command))) {
            const approved = await askConfirmation(st, `Run shell command? ${command}`);
            if (!approved) {
              const output = redactSecrets(await afterToolResult(
                toolHookContext(call.function.name, args, call.id),
                "Shell command cancelled by user.",
                new Error("Shell command cancelled by user."),
              ), config);
              logAction("tool_cancelled", { name: call.function.name });
              debugCall(config, "tool", "cancelled", { name: call.function.name });
              addEntry({ kind: "tool", text: output });
              st.messages.push({
                role: "tool",
                tool_call_id: call.id,
                name: call.function.name,
                content: output,
              });
              // The context just grew: move the ctx readout now instead of
              // leaving it stale until the next request's snapshot.
              st.tokensUsed = estimateContextTokens(st.messages);
              continue;
            }
          }
        }
        pending.push({ call, args });
      }
      drawNow();

      // Pass 2: start every surviving call at once. All tool kinds share one
      // global budget of MAX_PARALLEL_TASKS running tasks - file tools, MCP
      // calls and live shells together; the 17th stacks in the queue and
      // starts as soon as a slot frees, while inference keeps running. A
      // shell job takes its slot itself and holds it from spawn to exit, so
      // the wrapper must not claim a second one for it.
      await Promise.all(
        pending.map(async ({ call, args }) => {
          const exec = async (): Promise<string> => {
            try {
              const isMcp = isMcpToolName(call.function.name);
              // A tool switched off per server is refused in words, the way a
              // switched-off built-in is: the model reads a sentence it can act
              // on instead of a stack trace, in case it calls the name anyway.
              if (isMcp && !mcpToolEnabled(config, call.function.name)) {
                const output =
                  `Tool "${call.function.name}" is switched off in cucode's settings (config menu, MCP tab, ` +
                  "the server's tools), so it is unavailable this session. Work without it, or ask the user to enable it.";
                return await afterToolResult(toolHookContext(call.function.name, args, call.id), output, new Error(output));
              }
              const output = isMcp
                ? await callMcpTool(mcpConns, call.function.name, args)
                : await runTool(
                    call.function.name,
                    args,
                    config,
                    process.cwd(),
                    (job) => onShellBackgrounded(job, st),
                    outsidePolicyFor(st),
                    st.mode,
                    (question, options) => askUserQuestion(st, question, options),
                    st.cucodeMode,
                    controller.signal,
                    // A delegated worker gets the same subtask treatment as a
                    // background shell: a tab of its own and a live pane, so the
                    // user watches the reading instead of waiting blind.
                    {
                      started: (worker) => onSubagentStarted(worker, st),
                      progress: () => drawNow(),
                      finished: (worker, outcome) => onSubagentFinished(worker, outcome),
                    },
                    st,
                    { skipToolCallHook: true, callId: call.id },
                  );
              return isMcp
                ? await afterToolResult(toolHookContext(call.function.name, args, call.id), output)
                : output;
            } catch (error) {
              const output = `Tool error: ${(error as Error).message}`;
              return isMcpToolName(call.function.name)
                ? await afterToolResult(toolHookContext(call.function.name, args, call.id), output, error)
                : output;
            }
          };
          const output =
            call.function.name === "shell" ? await exec() : await TOOL_SLOTS.run(exec);
          await finishToolCall(call, args, output);
        }),
      );

      // An ask_user closed with Esc is the person taking the floor back: end
      // the turn here rather than letting the model pick a course and carry
      // on. The dismissal is already in context as the tool's result.
      if (st.askUserDismissed) {
        st.askUserDismissed = false;
        finishStatus = "cancelled";
        stopReason = "Ask dismissed - the turn stopped; the floor is yours.";
        st.resumePending = true;
        broke = true;
      }
      if (broke) break;
      // The tool round is complete (every tool result is in the context):
      // queued messages land here, before the next API call.
      drainQueueIntoContext(st);
      steps += 1;
    }

    if (stopReason) {
      if (finishStatus === "accepted") finishStatus = "attempt";
      info(stopReason);
      st.resumePending = true;
    } else if (config.maxSteps > 0 && steps >= config.maxSteps) {
      finishStatus = "attempt";
      info(`Stopped after ${config.maxSteps} steps.`);
      st.resumePending = true;
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const normalizedMessage = message.toLowerCase();
    finishStatus = normalizedMessage.includes("abort")
      ? "cancelled"
      : normalizedMessage.includes("timeout") ? "timeout" : "attempt";
    logAction("turn_error", { message });
    debugCall(config, "turn", "error", { message });
    // An interrupted or failed stream still generated tokens: count what
    // arrived, with the measured window as the time base.
    foldRequestSpeed(st, st.outputTokens);
    flushStepEntries();
    if (message.toLowerCase().includes("abort")) {
      debugCall(config, "turn", "partial_discarded", { outputTokens: st.outputTokens });
      info("Generation interrupted.");
    } else {
      addEntry({ kind: "error", text: message });
    }
    st.resumePending = true;
  } finally {
    flushStepEntries();
    st.streaming = false;
    st.escPending = false;
    st.abort = null;
    st.confirm = null;
  clearSpeedTargetIfOwned(st);
    stopSpeedWorker();
    drawNow();
    // A final answer can push the context past the trigger with no request
    // following it; compact at turn end so the session does not sit over the
    // trigger until the next prompt.
    await autoCompact();
    // Finish decisions are awaited before the turn is saved or queued work is
    // processed. A refusal becomes a continuation prompt, so the model gets a
    // chance to satisfy the plugin's unresolved checks.
    const finishResults = await invokePluginHookAsync("finish", {
      state: st,
      stopReason,
      steps,
      finishStatus,
    });
    const finishRefusal = finishResults
      .map((result) => result.refusal)
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .join("\n");
    const finishContinuation = finishResults
      .map((result) => result.continuation)
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .join("\n\n");
    if (finishRefusal || (finishStatus === "attempt" && finishContinuation)) {
      if (finishRefusal) stopReason = `Plugin refused finish: ${finishRefusal}`;
      st.resumePending = true;
      st.queue.unshift(finishContinuation || finishRefusal);
    }
    invokePluginHook("turnEnd", { state: st, stopReason, steps, finishStatus });
    scheduleSaveCurrentSession(st);
    logAction("session_saved", {
      id: st.session.id,
      name: st.session.name,
      tokens: st.tokensUsed,
      messages: st.messages.length,
    });
    refineSessionTitle(st);
    // A shell result that landed mid-turn but never reached a step boundary
    // (interrupted/failed turn) still belongs in the context. The user queue
    // is left for processQueue, which starts the follow-up turn.
    if (st.pendingShell.length) drainQueueIntoContext(st, true);
    processQueue(st);
    // Enter pressed while the stopped turn was still unwinding lands here,
    // after the turn settles and the queue had its chance to start a prompt.
    if (st.resumeAfterTurn && st.resumePending && !st.streaming && st.queue.length === 0) {
      st.resumeAfterTurn = false;
      resumeModel(st);
    }
  }
}

/** Nudge appended when an interrupted/stopped partial answer is resumed. */
const RESUME_NUDGE =
  "(cucode resume) Your previous generation was interrupted or stopped before it finished. Continue from where you stopped; do not repeat what you already wrote.";

/**
 * Resume a turn that stopped without finishing: an interrupted stream, an
 * ask_user dismissed with Esc, or a guardrail stop. The context already holds
 * the partial answer or the tool result, so the model continues from there.
 * Called when Enter lands in an empty composer while resumePending is set.
 */
export function resumeModel(st: AppState = state): void {
  if (st.streaming || st.compacting || !st.resumePending) return;
  st.resumePending = false;
  st.resumeAfterTurn = false;
  const last = st.messages[st.messages.length - 1];
  if (last?.role === "assistant") {
    const pendingCalls = last.tool_calls ?? [];
    if (pendingCalls.length) {
      // The turn stopped before these calls ran: answer each with a synthetic
      // tool result so the wire stays valid and the model can continue.
      for (const call of pendingCalls) {
        st.messages.push({
          role: "tool",
          tool_call_id: call.id,
          name: call.function.name,
          content: "[cucode resume] This tool call was not executed because the turn stopped; continue the task.",
        });
      }
    } else {
      st.messages.push({ role: "user", content: RESUME_NUDGE });
    }
    st.tokensUsed = estimateContextTokens(st.messages);
    drawNow();
  }
  logAction("turn_resume", { messages: st.messages.length });
  void runTurn(st);
}
