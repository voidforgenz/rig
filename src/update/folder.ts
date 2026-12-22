/**
 * What the updater keeps in Rig's home:
 *
 * - `updates/<version>/`: a downloaded update that passed every check, with its signed list.
 * - `updates/state.json`: versions that didn't start here, and the one on trial.
 * - `updates/lock`: held by the window that is downloading.
 * - `running/<pid>.json`: one for each open Rig, as an app is only replaced when nothing else runs it.
 *
 * An older Rig starts a newer one and reads what it wrote, so the state file keeps its shape.
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { pidAlive } from "../platform/pid.ts";
import { LIST_FILE, readUpdateList, SIGNATURE_FILE, type UpdateFile } from "./list.ts";

/** A new version that has replaced the app but has not shown its screen yet. */
export interface Trial {
  version: string;
  /** The version it replaced. */
  from: string;
  /** The app's path, and the old app beside it. */
  exe: string;
  backup: string;
}

export interface UpdateRecord {
  /** Versions that didn't start here. They are not tried again. */
  bad: string[];
  trial?: Trial | undefined;
  /** A version whose app couldn't be put in place. Only `/update` fetches it again. */
  stuck?: string | undefined;
}

/** Who asked: an update Rig fetched by itself is only installed in `auto` mode. */
export type StagedBy = "auto" | "user";

export interface Staged {
  version: string;
  file: UpdateFile;
  by: StagedBy;
  dir: string;
  app: string;
}

const RECORD = z.object({
  bad: z.array(z.string()),
  trial: z
    .object({ version: z.string(), from: z.string(), exe: z.string(), backup: z.string() })
    .optional(),
  stuck: z.string().optional(),
});
const RUNNING = z.object({ pid: z.number().int(), startedAt: z.number(), exe: z.string() });

export const updatesDir = (home: string) => join(home, "updates");
const recordPath = (home: string) => join(updatesDir(home), "state.json");
const lockPath = (home: string) => join(updatesDir(home), "lock");
const runningDir = (home: string) => join(home, "running");
/** Written last, so a folder without it is an unfinished download. */
const DONE_FILE = "done.json";

export const appName = (platform: NodeJS.Platform) => (platform === "win32" ? "rig.exe" : "rig");

/** The app's own file, not a link to it. */
export function realExe(exe: string): string {
  try {
    return realpathSync(exe);
  } catch {
    return exe;
  }
}

function writeWhole(path: string, text: string): void {
  mkdirSync(join(path, ".."), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text);
  renameSync(temp, path);
}

function readJson<T>(path: string, schema: z.ZodType<T>): T | undefined {
  try {
    return schema.safeParse(JSON.parse(readFileSync(path, "utf8"))).data;
  } catch {
    return undefined;
  }
}

export function readRecord(home: string): UpdateRecord {
  return readJson(recordPath(home), RECORD) ?? { bad: [] };
}

export function writeRecord(home: string, record: UpdateRecord): void {
  writeWhole(recordPath(home), JSON.stringify(record));
}

/** The new version drew its screen, so it stays. */
export function endTrial(home: string, exe: string): void {
  const { trial, ...rest } = readRecord(home);
  if (trial?.exe === exe) writeRecord(home, rest);
}

/** Marks a version's folder as checked and complete. */
export function finishStaged(
  dir: string,
  signed: { text: string; signature: string },
  by: StagedBy,
): void {
  writeFileSync(join(dir, LIST_FILE), signed.text);
  writeFileSync(join(dir, SIGNATURE_FILE), signed.signature);
  writeWhole(join(dir, DONE_FILE), JSON.stringify({ by }));
}

/** The user asked for the staged version, so it is installed whatever the mode. */
export function claimStaged(staged: Staged): void {
  writeWhole(join(staged.dir, DONE_FILE), JSON.stringify({ by: "user" }));
}

/** The update waiting to be installed. Its list's signature is checked again on every read. */
export function readStaged(
  home: string,
  o: { publicKey: string; current: string; system: string; platform: NodeJS.Platform },
): Staged | undefined {
  let names: string[];
  try {
    names = readdirSync(updatesDir(home));
  } catch {
    return undefined;
  }
  const { bad } = readRecord(home);
  for (const name of names) {
    const dir = join(updatesDir(home), name);
    const done = readJson(join(dir, DONE_FILE), z.object({ by: z.enum(["auto", "user"]) }));
    if (!done) continue;
    try {
      const list = readUpdateList({
        text: readFileSync(join(dir, LIST_FILE), "utf8"),
        signature: readFileSync(join(dir, SIGNATURE_FILE), "utf8"),
        ...o,
      });
      if (!list.ok || list.version !== name || bad.includes(name)) continue;
      const app = join(dir, appName(o.platform));
      return { version: name, file: list.file, by: done.by, dir, app };
    } catch {
      // half a folder: the next download clears it
    }
  }
  return undefined;
}

function removeFolders(home: string, which: (name: string) => boolean): void {
  let names: string[];
  try {
    names = readdirSync(updatesDir(home));
  } catch {
    return;
  }
  for (const name of names.filter(which)) {
    rmSync(join(updatesDir(home), name), { recursive: true, force: true });
  }
}

/** Removes every downloaded version. */
export const clearStaged = (home: string): void =>
  removeFolders(home, (name) => /^\d+\.\d+\.\d+$/.test(name));

/**
 * A folder of this window's own to download into, so no other can touch it. Removes those whose
 * window is gone.
 */
export function partialDir(home: string): string {
  removeFolders(home, (name) => {
    const [, pid, startedAt] = /^partial-(\d+)-(\d+)$/.exec(name) ?? [];
    return pid !== undefined && !going({ pid: Number(pid), startedAt: Number(startedAt) });
  });
  const dir = join(updatesDir(home), `partial-${process.pid}-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** A finished folder becomes the version waiting to be installed, in place of any other. */
export function promote(home: string, dir: string, version: string): void {
  clearStaged(home);
  renameSync(dir, join(updatesDir(home), version));
}

/** Still the process that wrote this. Where `ps` can't say, a record from before the last boot is not. */
function going(record: { pid: number; startedAt: number }): boolean {
  if (record.startedAt < Date.now() - uptime() * 1000 - 5_000) return false;
  return pidAlive(record.pid, record.startedAt);
}

/** A lock being written reads as empty for a moment. */
const LOCK_WRITE_MS = 5_000;

/** The lock is held by a window that is still open, or about to be. */
function lockHeld(path: string): boolean {
  const holder = readJson(path, RUNNING);
  if (holder) return going(holder);
  try {
    return Date.now() - statSync(path).mtimeMs < LOCK_WRITE_MS;
  } catch {
    return false; // let go meanwhile
  }
}

/**
 * Takes the download lock; undefined while another window holds it. It only saves downloading twice:
 * should two windows ever hold it, each still works in a folder of its own.
 */
export function takeLock(home: string): (() => void) | undefined {
  const path = lockPath(home);
  mkdirSync(updatesDir(home), { recursive: true });
  const own = JSON.stringify({ pid: process.pid, startedAt: Date.now(), exe: "" });
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(path, own, { flag: "wx" });
      return () => {
        if (readJson(path, RUNNING)?.pid === process.pid) rmSync(path, { force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (lockHeld(path)) return undefined;
      rmSync(path, { force: true });
    }
  }
  return undefined;
}

/** Notes that this Rig runs `exe`, until the returned function is called. */
export function noteRunning(home: string, exe: string, pid = process.pid): () => void {
  const path = join(runningDir(home), `${pid}.json`);
  writeWhole(path, JSON.stringify({ pid, startedAt: Date.now(), exe }));
  return () => rmSync(path, { force: true });
}

/** How many other open Rigs run `exe`. `own` is this Rig's supervisor. */
export function othersRunning(home: string, exe: string, own: number): number {
  let names: string[];
  try {
    names = readdirSync(runningDir(home));
  } catch {
    return 0;
  }
  let others = 0;
  for (const name of names.filter((n) => n.endsWith(".json"))) {
    const path = join(runningDir(home), name);
    const record = readJson(path, RUNNING);
    if (record?.pid === own) continue;
    if (record && going(record)) others += record.exe === exe ? 1 : 0;
    else rmSync(path, { force: true });
  }
  return others;
}
