// Plugin-owned configuration schemas.
//
// This module deliberately has no imports from config.ts, surfaces.ts or the
// plugin loader. The loader tags schemas with a plugin id; config.ts applies
// them while loading/saving settings, and the menu uses the same descriptors
// to validate edits. Unknown keys are still preserved by config.ts so a plugin
// can be disabled without losing its saved settings.

export type PluginConfigKind = "string" | "number" | "boolean" | "enum" | "json";

/** A declarative description of one top-level key in config.json. */
export interface PluginConfigSchema {
  key: string;
  kind?: PluginConfigKind;
  default?: unknown;
  /** Environment variable which overrides the saved value when present. */
  env?: string;
  /** Allowed values for an enum row. */
  choices?: readonly string[];
  min?: number;
  max?: number;
  integer?: boolean;
  /** Return an error message, or null/undefined when the value is valid. */
  validate?: (value: unknown) => string | null | undefined;
}

export interface PluginConfigIssue {
  key: string;
  message: string;
}

export interface PluginConfigParseResult {
  ok: boolean;
  value?: unknown;
  error?: string;
}

const schemasByPlugin = new Map<string, Map<string, PluginConfigSchema>>();

function inferKind(schema: PluginConfigSchema): PluginConfigKind {
  if (schema.kind) return schema.kind;
  if (schema.choices) return "enum";
  if (typeof schema.default === "boolean") return "boolean";
  if (typeof schema.default === "number") return "number";
  return "string";
}

/** Validate and normalize descriptors supplied by a module or plugin.json. */
export function normalizePluginConfigSchemas(raw: unknown): PluginConfigSchema[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error("plugin config must be an array of descriptors");
  return raw.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(`plugin config descriptor ${index} must be an object`);
    }
    const candidate = entry as Record<string, unknown>;
    const key = typeof candidate.key === "string" ? candidate.key.trim() : "";
    if (!key) throw new Error(`plugin config descriptor ${index} needs a key`);
    const kind = candidate.kind === undefined ? undefined : candidate.kind;
    if (kind !== undefined && !["string", "number", "boolean", "enum", "json"].includes(String(kind))) {
      throw new Error(`plugin config "${key}" has an unknown kind`);
    }
    const choices = candidate.choices === undefined
      ? undefined
      : Array.isArray(candidate.choices) && candidate.choices.every((choice) => typeof choice === "string")
        ? [...candidate.choices] as string[]
        : undefined;
    if (candidate.choices !== undefined && !choices) {
      throw new Error(`plugin config "${key}" choices must be strings`);
    }
    const schema: PluginConfigSchema = {
      key,
      kind: kind as PluginConfigKind | undefined,
      default: candidate.default,
      env: typeof candidate.env === "string" && candidate.env.trim() ? candidate.env.trim() : undefined,
      choices,
      min: typeof candidate.min === "number" ? candidate.min : undefined,
      max: typeof candidate.max === "number" ? candidate.max : undefined,
      integer: typeof candidate.integer === "boolean" ? candidate.integer : undefined,
      validate: typeof candidate.validate === "function"
        ? candidate.validate as (value: unknown) => string | null | undefined
        : undefined,
    };
    schema.kind = inferKind(schema);
    if (schema.kind === "enum" && !schema.choices?.length) {
      throw new Error(`plugin config "${key}" needs at least one choice`);
    }
    return schema;
  });
}

/** Replace the descriptors owned by one plugin. */
export function registerPluginConfigSchemas(pluginId: string, raw: unknown): void {
  const schemas = normalizePluginConfigSchemas(raw);
  const next = new Map<string, PluginConfigSchema>();
  for (const schema of schemas) next.set(schema.key, schema);
  schemasByPlugin.set(pluginId, next);
}

export function removePluginConfigSchemas(pluginId: string): void {
  schemasByPlugin.delete(pluginId);
}

export function clearPluginConfigSchemas(): void {
  schemasByPlugin.clear();
}

export function pluginConfigSchemas(): PluginConfigSchema[] {
  return [...schemasByPlugin.values()].flatMap((schemas) => [...schemas.values()]);
}

export function pluginConfigSchemasForPlugin(pluginId: string): PluginConfigSchema[] {
  return [...(schemasByPlugin.get(pluginId)?.values() ?? [])];
}

export function pluginConfigSchema(key: string): PluginConfigSchema | undefined {
  for (const schemas of schemasByPlugin.values()) {
    const schema = schemas.get(key);
    if (schema) return schema;
  }
  return undefined;
}

function booleanValue(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  if (/^(1|true|yes|include|on|show)$/i.test(value.trim())) return true;
  if (/^(0|false|no|exclude|off|hide)$/i.test(value.trim())) return false;
  return undefined;
}

/** Parse one saved, environment, or menu value according to its descriptor. */
export function parsePluginConfigValue(schema: PluginConfigSchema, input: unknown): PluginConfigParseResult {
  const kind = inferKind(schema);
  let value = input;
  if (kind === "json" && typeof input === "string") {
    try { value = JSON.parse(input); } catch { return { ok: false, error: "must be valid JSON" }; }
  }
  if (kind === "string") {
    if (typeof value !== "string") return { ok: false, error: "must be a string" };
  } else if (kind === "boolean") {
    const parsed = booleanValue(value);
    if (parsed === undefined) return { ok: false, error: "must be on or off" };
    value = parsed;
  } else if (kind === "number") {
    const parsed = typeof value === "number" ? value : Number(String(value).trim());
    if (!Number.isFinite(parsed)) return { ok: false, error: "must be a finite number" };
    if (schema.integer && !Number.isInteger(parsed)) return { ok: false, error: "must be an integer" };
    if (schema.min !== undefined && parsed < schema.min) return { ok: false, error: `must be at least ${schema.min}` };
    if (schema.max !== undefined && parsed > schema.max) return { ok: false, error: `must be at most ${schema.max}` };
    value = parsed;
  } else if (kind === "enum") {
    if (typeof value !== "string" || !schema.choices?.includes(value)) {
      return { ok: false, error: `must be one of: ${(schema.choices ?? []).join(", ")}` };
    }
  }
  const custom = schema.validate?.(value);
  if (custom) return { ok: false, error: custom };
  return { ok: true, value };
}

/**
 * Apply defaults and environment overrides to a live config object. Invalid
 * saved values are left alone and reported; a valid default is used when there
 * is no usable value. The returned issues are suitable for plugin diagnostics.
 */
export function applyPluginConfigSchemas(
  target: Record<string, unknown>,
  env: NodeJS.ProcessEnv = process.env,
): PluginConfigIssue[] {
  const issues: PluginConfigIssue[] = [];
  for (const schema of pluginConfigSchemas()) {
    const current = target[schema.key];
    const envValue = schema.env ? env[schema.env] : undefined;
    const candidate = envValue !== undefined ? envValue : current !== undefined ? current : schema.default;
    if (candidate === undefined) continue;
    const parsed = parsePluginConfigValue(schema, candidate);
    if (!parsed.ok) {
      issues.push({ key: schema.key, message: parsed.error ?? "invalid value" });
      if (current === undefined && schema.default !== undefined) {
        const fallback = parsePluginConfigValue(schema, schema.default);
        if (fallback.ok) target[schema.key] = fallback.value;
      }
      continue;
    }
    target[schema.key] = parsed.value;
  }
  return issues;
}

/** Validate and write one menu value. Unknown keys are not silently accepted. */
export function setPluginConfigValue(
  target: Record<string, unknown>,
  key: string,
  raw: unknown,
): PluginConfigParseResult {
  const schema = pluginConfigSchema(key);
  if (!schema) return { ok: false, error: `No plugin config schema is registered for "${key}".` };
  const parsed = parsePluginConfigValue(schema, raw);
  if (parsed.ok) target[key] = parsed.value;
  return parsed;
}

/** Menu-friendly representation of a plugin config value. */
export function pluginConfigValueText(value: unknown): string {
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  if (typeof value === "object") {
    try { return JSON.stringify(value); } catch { return String(value); }
  }
  return String(value);
}
