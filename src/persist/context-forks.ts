/**
 * `<rig home>/context-forks.json`: the context probe's forks not yet confirmed gone.
 * A quit or /reload during a measure can leave a fork that would show in /resume; the
 * next run sweeps the ids of windows that are no longer running. Windows share the file, so every
 * change is read-merge-write; a missing, corrupt or other-shape file reads as empty, and disk errors
 * never crash the app (they go to `onError`). Rig never touches ~/.claude itself.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { pidAlive } from "../platform/pid.ts";
import { writeAtomic } from "./runs.ts";

const VERSION = 1;

const FORKS = z.object({
  v: z.literal(VERSION),
  forks: z.array(
    z.object({
      id: z.string(),
      cwd: z.string(),
      /** The window that made the fork: its process, and when it started (pid reuse check). */
      pid: z.number(),
      startedAt: z.number(),
      at: z.number(),
    }),
  ),
});

type ForkEntry = z.infer<typeof FORKS>["forks"][number];

export function contextForksPath(root: string): string {
  return join(root, "context-forks.json");
}

/** The context probe's view of the store. */
export interface ForkStore {
  /** Saves a fork id as soon as the fork exists. */
  add(id: string, cwd: string): void;
  /** Forgets an id whose delete is confirmed. */
  remove(id: string): void;
  /** The ids saved by windows that are no longer running. */
  leftovers(): string[];
}

export interface ForkStoreOptions {
  /** The Rig home, `~/.rig` unless RIG_HOME says otherwise. */
  root: string;
  /** This window's process and start time. */
  pid: number;
  startedAt: number;
  /** Whether the window `pid` (started at `startedAt`) still runs; default `pidAlive`. */
  alive?: (pid: number, startedAt: number) => boolean;
  now?: () => number;
  write?: (path: string, text: string) => void;
  /** Where disk problems go (the debug log). */
  onError?(message: string): void;
}

export function createForkStore(o: ForkStoreOptions): ForkStore {
  const path = contextForksPath(o.root);
  const alive = o.alive ?? ((pid: number, startedAt: number) => pidAlive(pid, startedAt));
  const now = o.now ?? Date.now;
  const write = o.write ?? writeAtomic;
  const onError = o.onError ?? (() => {});

  const read = (): ForkEntry[] => {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      return []; // missing: nothing saved yet
    }
    try {
      const parsed = FORKS.safeParse(JSON.parse(text));
      if (parsed.success) return parsed.data.forks;
    } catch {
      // not JSON: reported below
    }
    onError(`context-forks.json was unreadable; starting it afresh (${path})`);
    return [];
  };

  const change = (edit: (forks: ForkEntry[]) => ForkEntry[]) => {
    try {
      write(path, JSON.stringify({ v: VERSION, forks: edit(read()) }));
    } catch (error) {
      onError(
        `couldn't save context-forks.json: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  return {
    add(id, cwd) {
      change((forks) => [
        ...forks.filter((f) => f.id !== id),
        { id, cwd, pid: o.pid, startedAt: o.startedAt, at: now() },
      ]);
    },
    remove(id) {
      change((forks) => forks.filter((f) => f.id !== id));
    },
    leftovers() {
      return read()
        .filter((f) => f.pid !== o.pid && !alive(f.pid, f.startedAt))
        .map((f) => f.id);
    },
  };
}
