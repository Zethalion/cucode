import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/**
 * Live-instance registry.
 *
 * Every running cucode writes ~/.cucode/pids/<pid>.json at startup and removes
 * it on exit. The shell approval gate reads the registry before letting a
 * kill-family command run unattended, and the registry answers three different
 * questions:
 *
 *   which PIDs are cucode?          -> never kill one of these unasked
 *   which PIDs did cucode start?    -> killing them is cucode cleaning up
 *                                     after itself: always safe
 *   everything else                 -> unrelated process: free to kill
 *
 * Each record carries the instance's own PID, the PIDs it started directly
 * (its shell jobs), and its ancestor chain. The ancestry is what makes the
 * tracking survive the shell boundary: a shell job runs as bash -> test runner
 * -> cucode, and a leftover grandchild is only attributable to us because its
 * chain passes through a PID we recorded. Children that are still running need
 * no bookkeeping at all - the gate sees them as descendants of our own PID.
 *
 * One file per PID keeps concurrent instances from clobbering each other. A
 * crashed instance leaves a stale file that the next scan prunes, since every
 * PID is probed for liveness first. A PID recycled onto an unrelated process
 * can therefore cause one extra confirm - never a missing one.
 *
 * CUCODE_PID_DIR redirects the registry (tests run against a temp dir).
 */
const MAX_TRACKED_SPAWNS = 300;

interface InstanceRecord {
  pid: number;
  startedAt: number;
  /** Direct children this instance started: its shell jobs. */
  spawned: number[];
  /** Ancestor chain above this instance, backfilled just after startup. */
  lineage: number[];
}

/** PIDs this process started, kept in memory and mirrored to our record. */
const ownSpawns = new Set<number>();
/** Our ancestor chain, filled in by setInstanceLineage(). */
let ownLineage: number[] = [];

function pidDir(): string {
  return (
    process.env.CUCODE_PID_DIR ||
    join(process.env.CUCODE_HOME || homedir(), ".cucode", "pids")
  );
}

function recordPath(pid: number): string {
  return join(pidDir(), `${pid}.pid`);
}

function writeOwnRecord(): void {
  // Dead starts stay in the list on purpose: they are historical markers, and
  // a leftover instance's ancestry still names the shell job that launched it
  // long after that job has exited.
  const record: InstanceRecord = {
    pid: process.pid,
    startedAt: Date.now(),
    spawned: [...ownSpawns].slice(-MAX_TRACKED_SPAWNS),
    lineage: ownLineage,
  };
  writeFileSync(recordPath(process.pid), JSON.stringify(record));
}

export function registerInstancePid(): void {
  try {
    mkdirSync(pidDir(), { recursive: true });
    writeOwnRecord();
  } catch {
    // best effort: an unwritable home dir must never break the TUI
  }
}

/**
 * Record our ancestor chain (parent, grandparent, ...). Filled in a moment
 * after startup because resolving it costs a process-table probe; the gate
 * only needs it once another instance evaluates a kill.
 */
export function setInstanceLineage(chain: number[]): void {
  ownLineage = chain.filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
  scheduleOwnRecordWrite();
}

/** Note a process we just started, so a later kill of it needs no confirm. */
export function noteSpawnedPid(pid: number): void {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return;
  ownSpawns.add(pid);
  scheduleOwnRecordWrite();
}

// Debounced record writes: noteSpawnedPid fires on every shell job start and
// each one used to rewrite the record file synchronously. This process never
// reads its own file (spawnedPids seeds roots from the in-memory set), and a
// sibling's gate only consults it for kill decisions, so the file may lag a
// beat. flushInstanceRecord() forces the write when a reader needs it now.
let recordWriteTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleOwnRecordWrite(): void {
  if (recordWriteTimer) return;
  recordWriteTimer = setTimeout(() => {
    recordWriteTimer = null;
    try {
      writeOwnRecord();
    } catch {
      // ignore: the in-memory state still protects this session's children
    }
  }, 100);
  recordWriteTimer.unref?.();
}

export function flushInstanceRecord(): void {
  if (recordWriteTimer) {
    clearTimeout(recordWriteTimer);
    recordWriteTimer = null;
  }
  try {
    writeOwnRecord();
  } catch {
    // ignore: same tolerance as the immediate path
  }
}

export function unregisterInstancePid(): void {
  if (recordWriteTimer) {
    clearTimeout(recordWriteTimer);
    recordWriteTimer = null;
  }
  try {
    rmSync(recordPath(process.pid), { force: true });
  } catch {
    // ignore: nothing to clean up if the write never happened
  }
}

/**
 * Is a PID currently running? Signal 0 is an existence probe that never
 * terminates the target (verified on Windows, where libuv opens the process
 * handle and checks the exit code instead of signalling).
 */
export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as { code?: string }).code === "EPERM"; // exists, just not ours to signal
  }
}

function parseRecord(text: string, pid: number): InstanceRecord | null {
  try {
    const raw = JSON.parse(text) as Partial<InstanceRecord>;
    return {
      pid,
      startedAt: typeof raw.startedAt === "number" ? raw.startedAt : 0,
      spawned: Array.isArray(raw.spawned) ? raw.spawned.filter((n) => Number.isInteger(n)) : [],
      lineage: Array.isArray(raw.lineage) ? raw.lineage.filter((n) => Number.isInteger(n)) : [],
    };
  } catch {
    return null; // half-written or pre-format file: ignore this instance
  }
}

/** Every live instance record; files belonging to dead PIDs are pruned. */
function readRegistry(): InstanceRecord[] {
  const records: InstanceRecord[] = [];
  let entries: string[];
  try {
    entries = readdirSync(pidDir());
  } catch {
    return records; // no registry yet (first run, or unwritable home)
  }
  for (const entry of entries) {
    if (!entry.endsWith(".pid")) continue;
    const pid = Number(entry.slice(0, -".pid".length));
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (!pidAlive(pid)) {
      try {
        rmSync(join(pidDir(), entry), { force: true }); // crashed instance: prune
      } catch {
        // ignore
      }
      continue;
    }
    // A live PID with a damaged or half-written record still counts as an
    // instance: losing the metadata must not drop the protection itself.
    let record: InstanceRecord | null = null;
    try {
      record = parseRecord(readFileSync(join(pidDir(), entry), "utf8"), pid);
    } catch {
      // unreadable: fall through to the bare record below
    }
    records.push(record ?? { pid, startedAt: 0, spawned: [], lineage: [] });
  }
  return records;
}

/** PIDs of every live cucode instance, always including this process. */
export function liveInstancePids(): Set<number> {
  const pids = new Set<number>([process.pid]);
  for (const record of readRegistry()) pids.add(record.pid);
  return pids;
}

/**
 * PIDs that belong to cucode's own doing: every process some instance started,
 * plus every instance whose ancestry passes through one of those starts (a
 * smoke test's leftover cucode windows, build children, test runners). Never
 * includes this process, which must stay protected.
 */
export function spawnedPids(): Set<number> {
  const records = readRegistry();
  const roots = new Set<number>();
  for (const pid of ownSpawns) roots.add(pid);
  for (const record of records) {
    // Recorded starts count even when they have exited: the shell job that
    // launched a leftover is long gone, and its PID is the only proof left.
    for (const pid of record.spawned) roots.add(pid);
  }

  // An instance is ours when its lineage hits a PID we started. Repeat until
  // stable so chains of instances (us -> test runner -> spawned cucode) close.
  const ours = new Set<number>();
  for (const record of records) {
    if (record.pid === process.pid) continue;
    if (record.lineage.some((pid) => roots.has(pid))) ours.add(record.pid);
  }
  for (let pass = 0; pass < records.length; pass += 1) {
    let grew = false;
    for (const record of records) {
      if (ours.has(record.pid)) continue;
      if (record.lineage.some((pid) => roots.has(pid) || ours.has(pid))) {
        ours.add(record.pid);
        grew = true;
      }
    }
    if (!grew) break;
  }

  const spawned = new Set<number>();
  for (const pid of roots) if (pid !== process.pid) spawned.add(pid);
  for (const pid of ours) spawned.add(pid);
  return spawned;
}
