// Protocol entrypoint contributions.
//
// Kept independent of the plugin loader so main.ts can resolve a CLI mode
// through the same registry used by external plugins. A protocol owns its
// transport; core only supplies config, workspace, and arguments.

import type { Config } from "./config";

export interface PluginProtocolContext {
  config: Config;
  cwd: string;
  /** Arguments following the protocol mode (for example, web's port flags). */
  args: string[];
}

export interface PluginProtocolEntrypoint {
  id: string;
  /** CLI mode, such as "web" or "acp". */
  mode: string;
  /** Optional owner id used for diagnostics and teardown. */
  pluginId?: string;
  start: (context: PluginProtocolContext) => void | Promise<void>;
  stop?: (context: PluginProtocolContext) => void | Promise<void>;
}

interface ProtocolRecord {
  pluginId?: string;
  entrypoint: PluginProtocolEntrypoint;
}

const protocols: ProtocolRecord[] = [];

/** Register or replace one stable entrypoint id. */
export function registerProtocolEntrypoint(entrypoint: PluginProtocolEntrypoint): void {
  const existing = protocols.findIndex((record) => record.entrypoint.id === entrypoint.id);
  const record = { pluginId: entrypoint.pluginId, entrypoint };
  if (existing >= 0) protocols[existing] = record;
  else protocols.push(record);
}

export function removeProtocolEntrypoints(pluginId: string): void {
  for (let i = protocols.length - 1; i >= 0; i -= 1) {
    if (protocols[i].pluginId === pluginId) protocols.splice(i, 1);
  }
}

export function protocolEntrypoints(): PluginProtocolEntrypoint[] {
  return protocols.map((record) => record.entrypoint);
}

/** Start the entrypoint for a CLI mode. False means core/TUI fallback. */
export async function startProtocolEntrypoint(
  mode: string,
  context: PluginProtocolContext,
): Promise<boolean> {
  const record = [...protocols].reverse().find((candidate) => candidate.entrypoint.mode === mode);
  if (!record) return false;
  await record.entrypoint.start(context);
  return true;
}

/** Stop every protocol transport during plugin shutdown. */
export async function stopProtocolEntrypoints(context: PluginProtocolContext): Promise<void> {
  for (const record of [...protocols].reverse()) {
    if (!record.entrypoint.stop) continue;
    try { await record.entrypoint.stop(context); }
    catch { /* shutdown must continue even when a transport is already closed */ }
  }
}
