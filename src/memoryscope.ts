// Which memory store a session speaks with, resolved from the surface it runs
// on and the folder it was started in.
//
// Code mode keeps its facts in the folder: `<cwd>/.cucode/memory.db`, so what
// cucode learns about one repository never shows up as a fact about another,
// and a fresh folder starts with a clean head. `memoryScope: "global"` puts the
// coding agent back on the machine-wide store for anyone who wants one brain
// across everything.
//
// Chat mode asks the persona. A persona created with local memory gets its own
// file inside the launch folder, named after it (`<cwd>/.cucode/memory/<persona>.db`),
// which is what lets several personas share a folder without sharing a head,
// and lets the same persona be a different person somewhere else. A global
// persona keeps using the shared store, exactly as it did before.

import { config } from "./config";
import { activeStore, folderStore, globalStore, personaStore, setActiveStore, type MemoryStore } from "./memory";
import type { CucodeMode } from "./mode";
import type { PersonaProfile } from "./plugins/personaProfiles";
import { surfaceFor } from "./surfaces";

export type { MemoryStore, MemoryStoreScope } from "./memory";

/** The store a coding session writes to. */
export function codeMemoryStore(cwd = process.cwd()): MemoryStore {
  return config.memoryScope === "global" ? globalStore() : folderStore(cwd);
}

/** The store a persona speaks with; no persona means the shared store. */
export function chatMemoryStore(persona: PersonaProfile | null, cwd = process.cwd()): MemoryStore {
  if (!persona) return globalStore();
  return persona.memoryScope === "local" ? personaStore(cwd, persona.name) : globalStore();
}

/**
 * Point the memory module at the store this session should be using and return
 * it. Cheap enough to call on every tab activation, persona switch and mode
 * switch: an already-open store keeps its handle, so nothing re-migrates.
 */
export function applyMemoryStore(
  mode: CucodeMode,
  persona: PersonaProfile | null,
  cwd = process.cwd(),
): MemoryStore {
  const surface = surfaceFor(mode);
  const store = surface?.memoryStore
    ? surface.memoryStore(persona, cwd)
    : codeMemoryStore(cwd);
  setActiveStore(store);
  return store;
}

/** How to name the live store to a human: `/memory path` and the notices. */
export function memoryStoreLabel(store: MemoryStore = activeStore()): string {
  if (store.scope === "global") return `global · ${store.dbPath}`;
  if (store.scope === "persona") return `${store.label} · ${store.dbPath}`;
  return `this folder · ${store.dbPath}`;
}
