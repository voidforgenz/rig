/**
 * The running Rig's half of an update: looks for a newer release at start and once a day, and brings
 * it to Rig's home. The supervisor installs it at the next start (`installer.ts`). A check nobody
 * asked for never shows an error.
 */

import { type Found, look, type Run, stage } from "./fetch.ts";
import {
  claimStaged,
  clearStaged,
  othersRunning,
  readRecord,
  readStaged,
  realExe,
  type Staged,
  takeLock,
} from "./folder.ts";
import { thisSystem } from "./list.ts";
import type { UpdateMode } from "./mode.ts";
import { canReplace } from "./replace.ts";
import { LATEST_PAGE, releasePage, UPDATE_SOURCE, type UpdateSource } from "./source.ts";

/** What `/update` shows. */
export type UpdateProgress =
  | { phase: "idle" }
  | { phase: "checking" }
  | { phase: "downloading"; version: string; received: number; total: number }
  | { phase: "newest" }
  | { phase: "ready"; version: string }
  /** It has to be downloaded by hand, for the reason given. */
  | { phase: "manual"; reason: string; url: string }
  | { phase: "failed"; reason: string };

/** What the input's hint offers: `/update` restarts into it (`ready`), or fetches it first. */
export interface UpdateOffer {
  version: string;
  ready: boolean;
  /** Rig can't replace its own app: where to get it. */
  url?: string;
}

export interface UpdateStatus {
  progress: UpdateProgress;
  offer?: UpdateOffer | undefined;
}

export interface Updater {
  status(): UpdateStatus;
  /** The user asks: checks now and downloads whatever the mode. */
  update(): void;
  /** Other open Rigs, which an update waits for. */
  others(): number;
  stop(): void;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** A sleeping laptop stops timers, so the day is counted by the clock. */
const TICK_MS = 30 * 60 * 1000;
const LOCK_POLL_MS = 1_000;
const PROGRESS_STEP = 1_000_000;

export function createUpdater(o: {
  home: string;
  current: string;
  mode: UpdateMode;
  onChange(status: UpdateStatus): void;
  log(message: string): void;
  /** The supervisor's pid, which `running/` knows this Rig by. */
  supervisor?: number;
  source?: UpdateSource;
  exe?: string;
  platform?: NodeJS.Platform;
  run?: Run;
  lockPollMs?: number;
}): Updater {
  const { home, current } = o;
  const source = o.source ?? UPDATE_SOURCE;
  const platform = o.platform ?? process.platform;
  const system = thisSystem();
  const exe = realExe(o.exe ?? process.execPath);
  const stopped = new AbortController();
  let status: UpdateStatus = { progress: { phase: "idle" } };
  let checkedAt = 0;
  let running = false;
  /** The check under way was asked for, from its start or while it ran. */
  let asked = false;

  const set = (next: Partial<UpdateStatus>) => {
    if (stopped.signal.aborted) return;
    status = { ...status, ...next };
    o.onChange(status);
  };
  const staged = (): Staged | undefined =>
    readStaged(home, { publicKey: source.publicKey, current, system, platform });
  const ready = (waiting: Staged) => {
    const { version } = waiting;
    if (asked && waiting.by !== "user") {
      try {
        claimStaged(waiting);
      } catch (error) {
        // In auto mode it is installed all the same.
        const reason = error instanceof Error ? error.message : String(error);
        o.log(`update ${version} not claimed: ${reason}`);
        if (o.mode !== "auto") return set({ progress: { phase: "failed", reason } });
      }
    }
    set({ progress: { phase: "ready", version }, offer: { version, ready: true } });
  };
  const manual = (reason: string, version?: string) =>
    set({
      progress: { phase: "manual", reason, url: version ? releasePage(version) : LATEST_PAGE },
      ...(version ? { offer: { version, ready: false, url: releasePage(version) } } : {}),
    });

  /** Downloads `found`, or waits for the window that already is. */
  const fetchIt = async (found: Found): Promise<void> => {
    const { version, file } = found;
    const downloading = (received: number) =>
      set({ progress: { phase: "downloading", version, received, total: file.size } });
    downloading(0);
    let release = takeLock(home);
    while (!release) {
      await Bun.sleep(o.lockPollMs ?? LOCK_POLL_MS);
      stopped.signal.throwIfAborted();
      release = takeLock(home);
    }
    try {
      if (staged()?.version === version) return;
      let shown = 0;
      await stage(found, source, {
        home,
        exe,
        platform,
        by: () => (asked ? "user" : "auto"),
        signal: stopped.signal,
        onProgress(received) {
          if (received - shown < PROGRESS_STEP && received !== file.size) return;
          shown = received;
          downloading(received);
        },
        ...(o.run ? { run: o.run } : {}),
      });
    } finally {
      release();
    }
  };

  const check = async (): Promise<void> => {
    set({ progress: { phase: "checking" } });
    if (!source.publicKey) return manual("This build of Rig can't check for updates");
    checkedAt = Date.now();
    const looked = await look(source, { current, system, signal: stopped.signal });
    if (!looked.found) {
      const waiting = staged();
      // The newest release is no longer the one downloaded, or its signature is gone: withdrawn.
      const withdrawn = looked.why === "not newer" || looked.unsigned === waiting?.version;
      if (waiting && !withdrawn) return ready(waiting);
      if (waiting) clearStaged(home);
      if (looked.why === "none" || looked.why === "not newer") {
        return set({ progress: { phase: "newest" }, offer: undefined });
      }
      o.log(`update list refused: ${looked.why}`);
      return manual(
        looked.why === "no app"
          ? "The newest release has no app for this system"
          : looked.why === "shape"
            ? "This Rig is too old to read the newest release's update list"
            : "The newest release's signature is wrong, so Rig won't install it",
      );
    }
    const { found } = looked;
    const { bad, stuck } = readRecord(home);
    if (bad.includes(found.version)) {
      // No offer: it has already been tried.
      const reason = `Rig ${found.version} didn't start here, so Rig won't install it again`;
      return set({ progress: { phase: "manual", reason, url: releasePage(found.version) } });
    }
    if (!canReplace(exe)) {
      return manual(
        `Rig ${found.version} is out, but Rig can't replace its own app`,
        found.version,
      );
    }
    if (stuck === found.version && !asked) {
      return manual(`Rig couldn't put ${found.version} in place`, found.version);
    }
    if (staged()?.version !== found.version) {
      if (o.mode !== "auto" && !asked) {
        return set({
          progress: { phase: "idle" },
          offer: { version: found.version, ready: false },
        });
      }
      await fetchIt(found);
    }
    const waiting = staged();
    if (!waiting) throw new Error("the download is gone");
    ready(waiting);
  };

  const start = (): void => {
    if (running) return;
    running = true;
    void (async () => {
      try {
        await check();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        o.log(`update check: ${reason}`);
        const waiting = staged();
        if (waiting) ready(waiting);
        else {
          const offer = status.offer?.ready ? undefined : status.offer;
          set({ progress: { phase: "failed", reason }, offer });
        }
      } finally {
        running = false;
      }
      // Asked for just after an automatic check had decided to only tell.
      if (asked && status.progress.phase === "idle") start();
      else asked = false;
    })();
  };

  const automatic = o.mode !== "off" && source.publicKey !== "";
  const waiting = source.publicKey ? staged() : undefined;
  if (waiting && (o.mode !== "off" || waiting.by === "user")) ready(waiting);
  if (automatic) start();
  const timer = setInterval(() => {
    if (automatic && Date.now() - checkedAt >= DAY_MS) start();
  }, TICK_MS);
  timer.unref();

  return {
    status: () => status,
    update() {
      asked = true;
      start();
    },
    others: () => othersRunning(home, exe, o.supervisor ?? process.pid),
    stop() {
      stopped.abort();
      clearInterval(timer);
    },
  };
}
