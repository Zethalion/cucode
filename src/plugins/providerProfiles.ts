// Built-in provider/profile plugin.
//
// The profile data and application contracts stay in providerProfiles.ts and
// modelProfiles.ts. This module owns the user-facing commands and the
// Connection config-menu contribution.

import { config as liveConfig, saveConfig, type Config } from "../config";
import { applySystemPrompt, state as liveState, tabs } from "../sessions";
import { info, startModelDetection, type AppState } from "../main";
import { startDeferredStartupDetection } from "../telemetry";
import { listProviderModels } from "../provider";
import {
  applyProfile,
  listProfiles,
  profileById,
  profileForModel,
  profileProblems,
  reloadProfiles,
} from "../modelProfiles";
import {
  PROVIDER_PROFILE_KINDS,
  clearProviderSelection,
  providerId,
  providerProfileKindLabel,
  normalizeProviderProfiles,
  reconcileProviderSelection,
  selectProviderProfile,
  type ProviderProfile,
  type ProviderProfileKind,
  type ProviderServerProfile,
} from "../providerProfiles";
import { clickRegions, drawNow } from "../render";
import { submit } from "../dispatch";
import { stripControls } from "../text";
import type { MenuField, ModelPopupItem } from "../ui";
import type { PluginContext } from "../plugins";
import type { PluginKeyEvent, PluginUiContext } from "../surfaces";

export const manifest = {
  id: "provider-profiles",
  name: "Provider Profiles",
  version: "1.0.0",
  description: "Saved provider connections, model-family profiles, and model commands.",
  builtIn: true,
  defaultEnabled: true,
} as const;

const PROVIDER_USAGE =
  "Usage: /provider [list] · /provider use <profile> [server] [model] · " +
  "/provider add <id> <local|custom|other> [url] [model] · /provider remove <profile>\n" +
  "/provider server add <profile> <server> <url> [apiKey|-] [model,model] · " +
  "/provider server remove <profile> <server>\n" +
  "/provider model add <profile> <server> <model> · /provider model remove <profile> <server> <model>";

/** Persist profile edits and keep the active connection pointed at a real entry. */
function persistProviderProfiles(config: Config): void {
  reconcileProviderSelection(config);
  if (config.activeProviderProfile) {
    const profile = config.providerProfiles.find((candidate) => candidate.id === config.activeProviderProfile);
    const server = profile?.servers.find((candidate) => candidate.id === config.activeProviderServer)
      ?? profile?.servers[0];
    const model = server?.models.includes(config.model) ? config.model : undefined;
    const error = selectProviderProfile(config, config.activeProviderProfile, server?.id, model);
    if (error) clearProviderSelection(config);
  }
  saveConfig(config);
}

function providerCommand(rest: string, state: AppState, config: Config): void {
  const parts = rest.split(/\s+/).filter(Boolean);
  const sub = (parts[0] ?? "").toLowerCase();
  if (!sub || sub === "list") {
    if (!config.providerProfiles.length) {
      info("No provider profiles. Use /provider add <id> <local|custom|other>.");
      return;
    }
    const lines = config.providerProfiles.map((profile) => {
      const marker = profile.id === config.activeProviderProfile ? "*" : " ";
      const servers = profile.servers.length
        ? profile.servers.map((server) =>
            `    ${server.id}  ${server.url}  models: ${server.models.join(", ") || "(none)"}`)
          .join("\n")
        : "    (no servers)";
      return `${marker} ${profile.id} [${providerProfileKindLabel(profile.kind)}] ${profile.name}\n${servers}`;
    });
    info(lines.join("\n"));
    return;
  }
  if (sub === "use") {
    const profileId = providerId(parts[1] ?? "");
    if (!profileId) {
      info(PROVIDER_USAGE);
      return;
    }
    const serverId = parts[2] ? providerId(parts[2]) : undefined;
    const error = selectProviderProfile(config, profileId, serverId, parts[3]);
    if (error) {
      info(error);
      return;
    }
    persistProviderProfiles(config);
    applySystemPrompt(state, true);
    void startDeferredStartupDetection(true);
    const profile = config.providerProfiles.find((candidate) => candidate.id === config.activeProviderProfile);
    info(profile
      ? `Provider profile "${profile.name}" active: ${config.providerUrl} · ${config.model}`
      : "Manual provider connection selected.");
    return;
  }
  if (sub === "add") {
    const id = providerId(parts[1] ?? "");
    const kind = (parts[2] ?? "other").toLowerCase() as ProviderProfileKind;
    const url = parts[3] ?? "";
    const model = parts[4] ?? "";
    if (!id || !PROVIDER_PROFILE_KINDS.includes(kind) || Boolean(url) !== Boolean(model)) {
      info(PROVIDER_USAGE);
      return;
    }
    if (id === "manual") {
      info('Provider profile id "manual" is reserved for a manually edited connection.');
      return;
    }
    if (config.providerProfiles.some((profile) => profile.id === id)) {
      info(`Provider profile "${id}" already exists.`);
      return;
    }
    const profile: ProviderProfile = { id, name: id, kind, servers: [] };
    if (url && model) {
      profile.servers.push({ id: "default", name: "Default", url, apiKey: "", models: [model] });
    }
    config.providerProfiles.push(profile);
    persistProviderProfiles(config);
    info(`Provider profile "${id}" created (${providerProfileKindLabel(kind)}).`);
    return;
  }
  if (sub === "remove") {
    const id = providerId(parts[1] ?? "");
    const index = config.providerProfiles.findIndex((profile) => profile.id === id);
    if (index < 0) {
      info(`No provider profile "${id}".`);
      return;
    }
    config.providerProfiles.splice(index, 1);
    persistProviderProfiles(config);
    info(`Provider profile "${id}" removed.`);
    return;
  }
  if (sub === "server" && (parts[1] === "add" || parts[1] === "remove")) {
    const action = parts[1];
    const profile = config.providerProfiles.find((candidate) => candidate.id === providerId(parts[2] ?? ""));
    const serverId = providerId(parts[3] ?? "");
    if (!profile || !serverId) {
      info(PROVIDER_USAGE);
      return;
    }
    if (action === "remove") {
      const index = profile.servers.findIndex((server) => server.id === serverId);
      if (index < 0) {
        info(`No server "${serverId}" in provider profile "${profile.id}".`);
        return;
      }
      profile.servers.splice(index, 1);
    } else {
      const url = parts[4] ?? "";
      const apiKey = parts[5] === "-" ? "" : parts[5] ?? "";
      const models = [...new Set((parts[6] ?? "").split(",").map((model) => model.trim()).filter(Boolean))];
      if (!url) {
        info(PROVIDER_USAGE);
        return;
      }
      if (profile.servers.some((server) => server.id === serverId)) {
        info(`Server "${serverId}" already exists in provider profile "${profile.id}".`);
        return;
      }
      profile.servers.push({ id: serverId, name: serverId, url, apiKey, models });
    }
    persistProviderProfiles(config);
    info(`Provider server "${serverId}" ${action === "add" ? "added to" : "removed from"} "${profile.id}".`);
    return;
  }
  if (sub === "model" && (parts[1] === "add" || parts[1] === "remove")) {
    const action = parts[1];
    const profile = config.providerProfiles.find((candidate) => candidate.id === providerId(parts[2] ?? ""));
    const server = profile?.servers.find((candidate) => candidate.id === providerId(parts[3] ?? ""));
    const model = parts[4] ?? "";
    if (!profile || !server || !model) {
      info(PROVIDER_USAGE);
      return;
    }
    if (action === "add") {
      if (!server.models.includes(model)) server.models.push(model);
    } else {
      if (!server.models.includes(model)) {
        info(`Model "${model}" is not saved on server "${server.id}".`);
        return;
      }
      server.models = server.models.filter((candidate) => candidate !== model);
    }
    persistProviderProfiles(config);
    info(`Model "${model}" ${action === "add" ? "added to" : "removed from"} ${profile.id}/${server.id}.`);
    return;
  }
  info(PROVIDER_USAGE);
}

function profileCommand(rest: string, state: AppState, config: Config): void {
  const word = rest.toLowerCase();
  if (!rest) {
    for (const line of listProfiles(config.modelProfileId)) info(line);
    const guess = profileForModel(config.model);
    const active =
      config.modelProfileId === ""
        ? 'none (auto-binding armed: a matching model is bound at startup)'
        : config.modelProfileId === "none"
          ? `none (opted out${guess ? `; this model would match "${guess.id}"` : ""} - "/profile auto" re-arms)`
          : config.modelProfileId;
    info(`Active: ${active}; current model matches ${guess ? `profile "${guess.id}"` : "no profile"}.`);
    for (const problem of profileProblems()) {
      info(`Profile file skipped: ${problem.file} - ${problem.message}`);
    }
    return;
  }
  if (word === "reload") {
    const loaded = reloadProfiles();
    const problems = profileProblems();
    info(`Reloaded ${loaded.length} model profile${loaded.length === 1 ? "" : "s"} from the profiles folders.`);
    for (const problem of problems) info(`Profile file skipped: ${problem.file} - ${problem.message}`);
    const bound = profileById(config.modelProfileId);
    if (bound && applyProfile(config, bound)) {
      saveConfig(config);
      applySystemPrompt(state, true);
      info(`Active profile "${bound.id}" re-applied: the file's knobs changed.`);
    }
    return;
  }
  if (word === "none" || word === "auto") {
    const target = word === "none" ? "none" : "";
    if (config.modelProfileId === target) {
      info(word === "none" ? "Auto-binding already opted out. /profile auto re-arms it." : "Auto-binding already armed.");
      return;
    }
    config.modelProfileId = target;
    saveConfig(config);
    applySystemPrompt(state, true);
    info(
      word === "none"
        ? 'Profile guidance off (knob values stay as they are); auto-binding stays opted out until "/profile auto".'
        : "Auto-binding re-armed: a profile matching the model is bound at startup or model change.",
    );
    return;
  }
  const next = profileById(rest);
  if (!next) {
    info(`No profile "${rest}". /profile lists the names; /profile none opts out of auto-binding.`);
    return;
  }
  if (applyProfile(config, next)) {
    saveConfig(config);
    applySystemPrompt(state, true);
    info(`Model profile "${next.id}" applied: its knobs and prompt guidance are active.`);
  }
}

function modelCommand(rest: string, state: AppState, config: Config): void {
  if (!rest) {
    info(`Current model: ${config.model}`);
    openModelPopup(state, config);
    void startModelDetection(true).then((name) => {
      if (!name) {
        info("Provider did not report a model; keeping the current one.");
        return;
      }
      if (state.modelPopup) refreshModelPopup(state, config);
    });
    void startDeferredStartupDetection(true);
    return;
  }
  clearProviderSelection(config);
  config.model = rest;
  const profile = profileForModel(rest);
  if (applyProfile(config, profile)) {
    applySystemPrompt(state, true);
    info(profile ? `Model profile "${profile.id}" applied.` : "Model profile cleared (no profile matches this model).");
  }
  saveConfig(config);
  info(`Model set to ${config.model}`);
  void startDeferredStartupDetection(true);
}

function modelsCommand(config: Config): void {
  info("Asking the provider for its model list...");
  const probedUrl = config.providerUrl;
  void listProviderModels(probedUrl).then((models) => {
    if (config.providerUrl !== probedUrl) return;
    if (models === null) {
      info("Provider did not answer the model list (/models unreachable).");
    } else if (models.length === 0) {
      info("Provider answered but lists no models.");
    } else {
      info(models.join("\n"));
    }
  });
}

/** Flatten saved provider profiles into the rows shown by the /model picker. */
function modelPopupItems(config: Config): ModelPopupItem[] {
  const items: ModelPopupItem[] = [];
  for (const profile of config.providerProfiles) {
    for (const server of profile.servers) {
      for (const model of server.models) {
        items.push({
          profileId: profile.id,
          serverId: server.id,
          provider: stripControls(profile.name),
          server: stripControls(server.name),
          url: server.url,
          model,
          current: server.url === config.providerUrl && model === config.model,
        });
      }
    }
  }
  if (config.model && !items.some((item) => item.url === config.providerUrl && item.model === config.model)) {
    items.unshift({
      profileId: "manual",
      serverId: "",
      provider: "Current connection",
      server: "Manual",
      url: config.providerUrl,
      model: config.model,
      current: true,
    });
  }
  return items;
}

function initialModelPopupIndex(items: ModelPopupItem[], config: Config): number {
  const active = items.findIndex((item) =>
    item.profileId === config.activeProviderProfile &&
    item.serverId === config.activeProviderServer &&
    item.model === config.model,
  );
  if (active >= 0) return active;
  const current = items.findIndex((item) => item.current);
  return current >= 0 ? current : 0;
}

function openModelPopup(state: AppState, config: Config): void {
  const items = modelPopupItems(config);
  if (items.length === 0) {
    info("No saved provider models. Add one with /provider model add.");
    return;
  }
  state.modelPopup = { items, index: initialModelPopupIndex(items, config) };
  drawNow();
}

function refreshModelPopup(state: AppState, config: Config): void {
  const popup = state.modelPopup;
  if (!popup) return;
  const items = modelPopupItems(config);
  if (items.length === 0) {
    closeModelPopup(state);
    return;
  }
  popup.items = items;
  popup.index = initialModelPopupIndex(items, config);
  drawNow();
}

function closeModelPopup(state: AppState): void {
  state.modelPopup = null;
  drawNow();
}

function moveModelPopup(state: AppState, step: number): void {
  const popup = state.modelPopup;
  if (!popup || popup.items.length === 0) return;
  const n = popup.items.length;
  popup.index = (popup.index + step + n) % n;
  drawNow();
}

function acceptModelPopup(state: AppState, config: Config): void {
  const popup = state.modelPopup;
  if (!popup || popup.items.length === 0) {
    closeModelPopup(state);
    return;
  }
  const item = popup.items[Math.min(popup.index, popup.items.length - 1)];
  state.modelPopup = null;

  let error: string | null = null;
  if (item.profileId === "manual") {
    clearProviderSelection(config);
    config.providerUrl = item.url;
    config.model = item.model;
  } else {
    error = selectProviderProfile(config, item.profileId, item.serverId, item.model);
  }
  if (error) {
    info(error);
    drawNow();
    return;
  }
  saveConfig(config);
  applySystemPrompt(state, true);
  void startDeferredStartupDetection(true);
  info(`Model set to ${config.model} (${item.provider} / ${item.server})`);
  drawNow();
}

/** The overlay owns both keyboard and mouse input while the picker is open. */
function handleModelPickerKey(key: PluginKeyEvent, context: PluginUiContext): boolean {
  const state = context.state;
  const popup = state.modelPopup;
  if (!popup) return false;
  if (key.kind === "mouse") {
    if (key.button === 64 || key.button === 65 || key.button === 66) {
      moveModelPopup(state, key.button === 64 ? -1 : 1);
      return true;
    }
    if (key.button !== 0) return true;
    const y = key.y ?? -1;
    const region = clickRegions.find((candidate) =>
      candidate.modelIndex !== undefined && y >= candidate.start && y <= candidate.end,
    );
    if (region && region.modelIndex !== undefined) {
      popup.index = region.modelIndex;
      acceptModelPopup(state, context.config);
    }
    return true;
  }
  if (key.kind === "esc") {
    closeModelPopup(state);
    return true;
  }
  if (key.kind === "enter") {
    if (!state.input.trim()) acceptModelPopup(state, context.config);
    else {
      state.modelPopup = null;
      submit();
    }
    return true;
  }
  if (key.kind === "up") {
    moveModelPopup(state, -1);
    return true;
  }
  if (key.kind === "down") {
    moveModelPopup(state, 1);
    return true;
  }
  if (key.kind === "pageup") {
    moveModelPopup(state, -5);
    return true;
  }
  if (key.kind === "pagedown") {
    moveModelPopup(state, 5);
    return true;
  }
  if (key.kind === "home") {
    popup.index = 0;
    drawNow();
    return true;
  }
  if (key.kind === "end") {
    popup.index = popup.items.length - 1;
    drawNow();
    return true;
  }
  return false;
}

/** Connection rows are rebuilt from the live config whenever the menu opens. */
function connectionFields(config: Config): MenuField[] {
  const activeProviderProfile = config.providerProfiles.find((profile) => profile.id === config.activeProviderProfile);
  const activeProviderServer = activeProviderProfile?.servers.find((server) => server.id === config.activeProviderServer)
    ?? activeProviderProfile?.servers[0];
  return [
    {
      key: "providerProfile",
      label: "Provider profile",
      value: config.activeProviderProfile || "manual",
      cycle: ["manual", ...config.providerProfiles.map((profile) => profile.id)],
      action: "providerProfileCycle",
      hint: "Saved provider profiles keep multiple servers and models together. Local, Custom and Other are starting points; /provider adds or edits them. Choose manual to edit the connection directly.",
    },
    {
      key: "providerServer",
      label: "Server",
      value: activeProviderProfile ? activeProviderServer?.id ?? "manual" : "manual",
      cycle: activeProviderProfile && activeProviderProfile.servers.length
        ? activeProviderProfile.servers.map((server) => server.id)
        : ["manual"],
      action: "providerServerCycle",
      hint: "Server within the selected provider profile. Each server can save its own URL, API key and list of models.",
    },
    {
      key: "providerUrl",
      label: "Provider URL",
      value: config.providerUrl,
      hint: "Base URL of the OpenAI-compatible server, usually ending in /v1. Works with local llama.cpp, Ollama or LM Studio as well as hosted APIs. Changing it re-probes the provider for its context size.",
    },
    {
      key: "apiKey",
      label: "API key",
      value: config.apiKey,
      hint: "Bearer token sent with every request. Leave empty for local servers that need no key; required by most hosted providers.",
    },
    {
      key: "model",
      label: "Model",
      value: config.model,
      cycle: activeProviderProfile && activeProviderServer && activeProviderServer.models.length > 0
        ? activeProviderServer.models
        : undefined,
      hint: "Model id requested from the provider. With a provider profile active, this row selects any model saved on the chosen server; choose manual in Provider profile to type an arbitrary id. /models lists what the provider exposes.",
    },
  ];
}

/** Keep dependent Connection rows in sync after a plugin-owned switch cycles. */
function syncConnectionFields(context: PluginUiContext): void {
  const menu = context.state.menu;
  if (!menu) return;
  const fields = menu.groups.flatMap((group) => group.fields);
  const profileField = fields.find((field) => field.key === "providerProfile");
  const serverField = fields.find((field) => field.key === "providerServer");
  if (!profileField || !serverField) return;
  const modelField = fields.find((field) => field.key === "model");
  const urlField = fields.find((field) => field.key === "providerUrl");
  const keyField = fields.find((field) => field.key === "apiKey");
  if (profileField.value === "manual") {
    serverField.value = "manual";
    serverField.cycle = ["manual"];
    if (modelField) modelField.cycle = undefined;
    return;
  }
  const profile = context.config.providerProfiles.find((candidate) => candidate.id === profileField.value);
  const server = profile?.servers.find((candidate) => candidate.id === serverField.value)
    ?? profile?.servers[0];
  if (!profile || !server) {
    serverField.value = "manual";
    serverField.cycle = ["manual"];
    if (modelField) modelField.cycle = undefined;
    return;
  }
  serverField.value = server.id;
  serverField.cycle = profile.servers.map((candidate) => candidate.id);
  if (modelField) {
    const requested = modelField.value;
    modelField.value = server.models.includes(requested) ? requested : server.models[0] ?? "";
    modelField.cycle = server.models.length ? server.models : undefined;
  }
  if (urlField) urlField.value = server.url;
  if (keyField) keyField.value = server.apiKey;
}

/** Apply the Connection rows as one selection, returning a validation error. */
function saveConnectionFields(fields: MenuField[], config: Config): string | undefined {
  const allFields = fields;
  const get = (key: MenuField["key"]): string => allFields.find((field) => field.key === key)?.value ?? "";
  let providerUrl = get("providerUrl").trim();
  let model = get("model").trim();
  let apiKey = get("apiKey");
  let selectedProfile: ProviderProfile | null = null;
  let selectedServer: ProviderServerProfile | null = null;
  let providerProfilesForSave: ProviderProfile[] | null = null;
  const profileField = allFields.find((field) => field.key === "providerProfile");
  const serverField = allFields.find((field) => field.key === "providerServer");
  if (!profileField && !serverField && !allFields.some((field) => field.key === "providerUrl")) return undefined;

  if (profileField && profileField.value !== "manual") {
    const selectionConfig = {
      ...config,
      providerProfiles: normalizeProviderProfiles(config.providerProfiles),
    } as Config;
    const profile = selectionConfig.providerProfiles.find((candidate) => candidate.id === profileField.value);
    let server = profile?.servers.find((candidate) => candidate.id === serverField?.value)
      ?? profile?.servers[0];
    const modelField = allFields.find((field) => field.key === "model");
    const requestedModel = modelField?.value.trim() ?? "";
    const selectionChanged = profileField.value !== config.activeProviderProfile
      || (config.activeProviderServer !== "" && (serverField?.value ?? "") !== config.activeProviderServer);
    if (profile && !server && providerUrl && requestedModel) {
      server = { id: "default", name: "Default", url: providerUrl, apiKey, models: [requestedModel] };
      profile.servers.push(server);
    }
    if (profile && server && !selectionChanged) {
      server.url = providerUrl;
      server.apiKey = apiKey;
      if (requestedModel && !modelField?.cycle?.length && !server.models.includes(requestedModel)) {
        server.models.push(requestedModel);
      }
      if (!requestedModel) return "Model is required.";
    }
    const selectedModel = server?.models.includes(requestedModel) ? requestedModel : server?.models[0];
    const error = selectProviderProfile(selectionConfig, profile?.id ?? profileField.value, server?.id, selectedModel);
    if (error) return error;
    if (profile && server && selectedModel) {
      selectedProfile = profile;
      selectedServer = server;
      providerProfilesForSave = selectionConfig.providerProfiles;
      providerUrl = selectionConfig.providerUrl;
      apiKey = selectionConfig.apiKey;
      model = selectionConfig.model;
      profileField.value = profile.id;
      if (serverField) {
        serverField.value = server.id;
        serverField.cycle = profile.servers.map((candidate) => candidate.id);
      }
      const urlField = allFields.find((field) => field.key === "providerUrl");
      const keyField = allFields.find((field) => field.key === "apiKey");
      if (urlField) urlField.value = server.url;
      if (keyField) keyField.value = server.apiKey;
      if (modelField) modelField.value = selectedModel;
    }
  }
  if (!providerUrl) return "Provider URL is required.";
  if (!model) return "Model is required.";

  const nextActiveProfile = selectedProfile?.id ?? "";
  const nextActiveServer = selectedServer?.id ?? "";
  const providerChanged = config.providerUrl !== providerUrl
    || config.model !== model
    || config.apiKey !== apiKey
    || config.activeProviderProfile !== nextActiveProfile
    || config.activeProviderServer !== nextActiveServer;
  if (providerProfilesForSave) config.providerProfiles = providerProfilesForSave;
  config.providerUrl = providerUrl;
  config.model = model;
  config.apiKey = apiKey;
  config.activeProviderProfile = nextActiveProfile;
  config.activeProviderServer = nextActiveServer;
  if (providerChanged) void startDeferredStartupDetection(true);
  return undefined;
}

export function activate(ctx: PluginContext): void {
  ctx.registerOverlay({ id: "provider-model-picker", handleKey: handleModelPickerKey });
  ctx.onDispose(() => {
    for (const tab of tabs) tab.modelPopup = null;
    if (liveState.modelPopup) liveState.modelPopup = null;
  });
  ctx.registerCommand({
    name: "model",
    description: "pick a saved provider/model, or set a model directly",
    surfaces: ["code"],
    handler: (rest, state, context) => {
      modelCommand(rest, state, context?.config ?? liveConfig);
      return true;
    },
  });
  ctx.registerCommand({
    name: "models",
    description: "list the models the provider exposes",
    surfaces: ["code"],
    handler: (_rest, _state, context) => {
      modelsCommand(context?.config ?? liveConfig);
      return true;
    },
  });
  ctx.registerCommand({
    name: "provider",
    description: "manage saved provider profiles, servers and models",
    surfaces: ["code"],
    handler: (rest, state, context) => {
      providerCommand(rest, state, context?.config ?? liveConfig);
      return true;
    },
  });
  ctx.registerCommand({
    name: "profile",
    description: "list or apply model-family profile files",
    surfaces: ["code"],
    handler: (rest, state, context) => {
      profileCommand(rest, state, context?.config ?? liveConfig);
      return true;
    },
  });
  ctx.registerConfigField({
    group: "Connection",
    before: "Files",
    fields: (config) => connectionFields(config),
    save: (fields, config) => saveConnectionFields(fields, config),
  });
  ctx.registerMenuAction({
    id: "providerProfileCycle",
    handler: (_field, context) => {
      syncConnectionFields(context);
      return true;
    },
  });
  ctx.registerMenuAction({
    id: "providerServerCycle",
    handler: (_field, context) => {
      syncConnectionFields(context);
      return true;
    },
  });
}
