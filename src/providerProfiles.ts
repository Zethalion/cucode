// Saved provider connections, separate from model-family tuning profiles.
// A provider profile contains any number of servers; each server contains any
// number of model ids. The active connection is still the ordinary
// providerUrl/apiKey/model trio used by every provider client.

import type { Config } from "./config";

export const PROVIDER_PROFILE_KINDS = ["local", "custom", "other"] as const;
export type ProviderProfileKind = (typeof PROVIDER_PROFILE_KINDS)[number];

export interface ProviderServerProfile {
  id: string;
  name: string;
  url: string;
  apiKey: string;
  models: string[];
}

export interface ProviderProfile {
  id: string;
  name: string;
  kind: ProviderProfileKind;
  servers: ProviderServerProfile[];
}

/** Fresh starting profiles; callers own the returned objects. */
export function defaultProviderProfiles(url: string, model: string): ProviderProfile[] {
  return [
    {
      id: "local",
      name: "Local",
      kind: "local",
      servers: [{ id: "default", name: "Default", url, apiKey: "", models: [model] }],
    },
    { id: "custom", name: "Custom", kind: "custom", servers: [] },
    { id: "other", name: "Other", kind: "other", servers: [] },
  ];
}

/** Stable, command-friendly id for a profile or server name. */
export function providerId(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

/** Validate and clone a saved provider-profile array. Invalid entries are skipped. */
export function normalizeProviderProfiles(value: unknown): ProviderProfile[] {
  if (!Array.isArray(value)) return [];
  const profiles: ProviderProfile[] = [];
  const profileIds = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const record = raw as Record<string, unknown>;
    const id = providerId(text(record.id) || text(record.name));
    if (!id || profileIds.has(id)) continue;
    const kind = PROVIDER_PROFILE_KINDS.includes(record.kind as ProviderProfileKind)
      ? record.kind as ProviderProfileKind
      : "other";
    const servers: ProviderServerProfile[] = [];
    const serverIds = new Set<string>();
    if (Array.isArray(record.servers)) {
      for (const rawServer of record.servers) {
        if (!rawServer || typeof rawServer !== "object" || Array.isArray(rawServer)) continue;
        const server = rawServer as Record<string, unknown>;
        const url = text(server.url);
        if (!url) continue;
        const serverId = providerId(text(server.id) || text(server.name) || `server-${servers.length + 1}`);
        if (!serverId || serverIds.has(serverId)) continue;
        serverIds.add(serverId);
        const models = Array.isArray(server.models)
          ? unique(server.models.map(text))
          : [];
        servers.push({
          id: serverId,
          name: text(server.name) || serverId,
          url,
          apiKey: typeof server.apiKey === "string" ? server.apiKey : "",
          models,
        });
      }
    }
    profileIds.add(id);
    profiles.push({
      id,
      name: text(record.name) || id,
      kind,
      servers,
    });
  }
  return profiles;
}

export function findProviderProfile(
  config: Pick<Config, "providerProfiles">,
  id: string,
): ProviderProfile | undefined {
  return config.providerProfiles.find((profile) => profile.id === id);
}

export function clearProviderSelection(config: Config): void {
  config.activeProviderProfile = "";
  config.activeProviderServer = "";
}

/**
 * Apply a saved profile/server/model to the live connection. Returns an error
 * message, or null on success. "manual" clears the saved selection without
 * changing the current connection values.
 */
export function selectProviderProfile(
  config: Config,
  profileId: string,
  serverId?: string,
  model?: string,
): string | null {
  if (!profileId || profileId === "manual") {
    clearProviderSelection(config);
    return null;
  }
  const profile = findProviderProfile(config, profileId);
  if (!profile) return `No provider profile "${profileId}".`;
  const server = serverId
    ? profile.servers.find((candidate) => candidate.id === serverId)
    : profile.servers[0];
  if (!server) {
    return serverId
      ? `No server "${serverId}" in provider profile "${profileId}".`
      : `Provider profile "${profileId}" has no servers.`;
  }
  if (!server.models.length) return `Provider server "${server.id}" has no models.`;
  if (model && !server.models.includes(model)) {
    return `Model "${model}" is not saved on provider server "${server.id}".`;
  }
  const selectedModel = model ?? server.models[0];
  config.providerUrl = server.url;
  config.apiKey = server.apiKey;
  config.model = selectedModel;
  config.activeProviderProfile = profile.id;
  config.activeProviderServer = server.id;
  return null;
}

/** Keep saved selection ids valid after a config layer or profile edit loads. */
export function reconcileProviderSelection(config: Config): void {
  const profile = findProviderProfile(config, config.activeProviderProfile);
  if (!profile) {
    clearProviderSelection(config);
    return;
  }
  const server = profile.servers.find((candidate) => candidate.id === config.activeProviderServer)
    ?? profile.servers[0];
  if (!server) {
    clearProviderSelection(config);
    return;
  }
  config.activeProviderProfile = profile.id;
  config.activeProviderServer = server.id;
}

export function providerProfileKindLabel(kind: ProviderProfileKind): string {
  return kind === "local" ? "Local" : kind === "custom" ? "Custom" : "Other";
}
