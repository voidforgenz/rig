/**
 * `~/.rig/runs/<id>.json`: one record per `rig` launch in a project directory. A run
 * lists its tabs' current sessions so /resume can offer whole runs. Records are small and written
 * only on tab changes, so plain sync fs calls are fine. Each file is zod-checked on read, and disk
 * errors never crash the app.
 */
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { STAGES, type Stage } from "../state/stages.ts";

const VERSION = 1;

export interface RunTab {
  sessionId: string;
  localModel?: string;
  /** A Claude tab's `model` config value, re-applied when the tab comes back. */
  model?: string;
  /** Sessions this tab held before its current one. They don't count for ownership. */
  earlier: string[];
  lastActiveAt: number;
  /** Stages a handoff carried onto the current session's todo strip; absent after /clear. */
  carried?: Stage[];
  /** The current session's last context reading, shown again on /reload (the replay sends none). */
  context?: ContextReading;
}

/** A context reading as the HUD shows it: tokens used of the window's size. */
export interface ContextReading {
  used: number;
  size: number;
  model?: string;
}

export interface RunRecord {
  v: 1;
  id: string;
  cwd: string;
  pid: number;
  startedAt: number;
  updatedAt: number;
  tabs: RunTab[];
}

const RUN = z.object({
  v: z.literal(VERSION),
  id: z.string(),
  cwd: z.string(),
  pid: z.number(),
  startedAt: z.number(),
  updatedAt: z.number(),
  tabs: z.array(
    z.object({
      sessionId: z.string(),
      localModel: z.string().optional(),
      model: z.string().optional(),
      earlier: z.array(z.string()),
      lastActiveAt: z.number(),
      carried: z.array(z.enum(STAGES)).optional(),
      context: z
        .object({ used: z.number(), size: z.number(), model: z.string().optional() })
        .optional(),
    }),
  ),
});

/** Writes `text` to a temp file beside `path`, then renames it over `path`. */
export const writeAtomic = (path: string, text: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, "utf8");
  renameSync(temp, path);
};

export interface RunRecorderOptions {
  /** The Rig home, `~/.rig` unless RIG_HOME says otherwise. */
  root: string;
  cwd: string;
  pid: number;
  now?: () => number;
  write?: (path: string, text: string) => void;
}

export function createRunRecorder(o: RunRecorderOptions): {
  id: string;
  sync(tabs: RunTab[]): void;
} {
  const now = o.now ?? Date.now;
  const write = o.write ?? writeAtomic;
  const startedAt = now();
  const id = `${startedAt}-${o.pid}`;
  const path = join(o.root, "runs", `${id}.json`);
  let hadTabs = false;
  return {
    id,
    sync(tabs) {
      if (tabs.length > 0) hadTabs = true;
      if (!hadTabs) return;
      const record: RunRecord = {
        v: VERSION,
        id,
        cwd: o.cwd,
        pid: o.pid,
        startedAt,
        updatedAt: now(),
        tabs,
      };
      try {
        write(path, JSON.stringify(record));
      } catch {
        // A run record is a convenience; losing one never stops the app.
      }
    },
  };
}

/** Every valid run record under `<root>/runs`; corrupt or other-version files are skipped. */
export function readRuns(root: string): RunRecord[] {
  const dir = join(root, "runs");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const records: RunRecord[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    try {
      const parsed = RUN.safeParse(JSON.parse(readFileSync(join(dir, name), "utf8")));
      if (parsed.success) records.push(parsed.data as RunRecord);
    } catch {
      // unreadable or not JSON: skipped
    }
  }
  return records;
}

export interface ListRunsOptions {
  cwd: string;
  currentRunId: string;
  /** True when the run that started at `startedAt` (ms) is still going in process `pid`. */
  alive(pid: number, startedAt: number): boolean;
  /** Keep only this many of the newest runs. */
  limit?: number;
}

/**
 * The runs /resume can offer. A session belongs to the latest run in this directory that has it as a
 * tab's current session, the current and live runs included, so older runs lose that tab. Then the
 * current run, runs still going in another process and runs left with no tabs are dropped. Newest first,
 * cut to `limit` when given.
 */
export function listRuns(records: RunRecord[], o: ListRunsOptions): RunRecord[] {
  const sameCwd = records.filter((r) => r.cwd === o.cwd).sort((a, b) => b.updatedAt - a.updatedAt);
  const owned = new Set<string>();
  const out: RunRecord[] = [];
  for (const r of sameCwd) {
    const tabs = r.tabs.filter((t) => !owned.has(t.sessionId));
    for (const t of r.tabs) owned.add(t.sessionId);
    const offered =
      r.id !== o.currentRunId && (r.pid === process.pid || !o.alive(r.pid, r.startedAt));
    if (offered && tabs.length > 0) out.push({ ...r, tabs });
  }
  return o.limit === undefined ? out : out.slice(0, o.limit);
}
