/**
 * `rig` runs the real Rig as a child sharing the terminal, so /reload can restart it in place. A
 * child exiting with RELOAD_EXIT has written its run id to the reload file; the next child restores
 * that run. Any other exit code ends `rig` with it. A built Rig is also updated here, between one
 * child and the next (`src/update/installer.ts`).
 */
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { selfCommand } from "../platform/self.ts";
import type { Installer } from "../update/installer.ts";

/** EX_TEMPFAIL: "try again". */
export const RELOAD_EXIT = 75;

export interface Child {
  exited: Promise<number>;
  kill(signal: NodeJS.Signals): void;
}

export interface SuperviseDeps {
  spawn(env: Record<string, string>): Child;
  /** Where a reloading child leaves its run id; `take` reads and clears it. */
  reloadFile: { path: string; take(): string | undefined };
  onChild?(child: Child): void;
  /** Installs updates; none from source. */
  installer?: Installer | undefined;
  /** The exit code for a signal that came while no child was there to get it. */
  ended?(): number | undefined;
}

/** The code for a child that could not even be started, as a shell gives it. */
const NOT_STARTED = 126;

export async function supervise(d: SuperviseDeps): Promise<number> {
  let restore: string | undefined;
  for (;;) {
    const env = {
      RIG_SUPERVISED: "1",
      RIG_RELOAD_FILE: d.reloadFile.path,
      ...(restore ? { RIG_RESTORE_RUN: restore } : {}),
      ...(await d.installer?.before()),
    };
    const ended = d.ended?.();
    if (ended !== undefined) return ended;
    let child: Child;
    try {
      child = d.spawn(env);
    } catch (error) {
      if (d.installer?.after(NOT_STARTED)) continue;
      throw error;
    }
    d.onChild?.(child);
    const code = await child.exited;
    // A new version that never got going: the old one is back, and starts with the same tabs.
    if (d.installer?.after(code)) continue;
    if (code !== RELOAD_EXIT) return code;
    restore = d.reloadFile.take();
  }
}

/**
 * The child handles these (it has the sessions to end); the supervisor only keeps itself alive until
 * the child exits. On darwin and linux it passes TERM and HUP on. On win32 it passes nothing: the
 * child shares the console and gets the close (SIGHUP) and Ctrl+Break (SIGBREAK) events itself, and
 * `kill()` with any of these signals there ends the child at once, skipping its shutdown. `missed`
 * gets a signal that finds no child: an update can take a second before the next one starts.
 */
export function relaySignals(
  proc: NodeJS.Process,
  current: () => Child | undefined,
  platform: NodeJS.Platform = process.platform,
  missed: (code: number) => void = () => {},
): void {
  const on = (signal: NodeJS.Signals, code: number, pass: boolean) =>
    proc.on(signal, () => {
      const child = current();
      if (!child) missed(code);
      else if (pass) child.kill(signal);
    });
  on("SIGTERM", 143, platform !== "win32");
  on("SIGHUP", 129, platform !== "win32");
  if (platform === "win32") on("SIGBREAK", 149, false);
  on("SIGINT", 130, false);
}

/** The child's command line: Rig again (`selfCommand`), with the same arguments. */
export function childCommand(
  args: string[],
  self: { command: string; args: string[] } = selfCommand(),
): string[] {
  return [self.command, ...self.args, ...args];
}

/** The real supervisor: Rig run again with the same arguments. */
export async function superviseMain(args: string[], installer?: Installer): Promise<number> {
  // Before an update moves the app: on Linux its path would follow the old file.
  const command = childCommand(args);
  const path = join(tmpdir(), `rig-reload-${process.pid}`);
  let current: Child | undefined;
  let ended: number | undefined;
  relaySignals(
    process,
    () => current,
    process.platform,
    (code) => {
      ended = code;
    },
  );
  const code = await supervise({
    installer,
    ended: () => ended,
    spawn: (env) => {
      const p = Bun.spawn(command, {
        env: { ...process.env, ...env },
        stdio: ["inherit", "inherit", "inherit"],
      });
      return { exited: p.exited, kill: (signal) => p.kill(signal) };
    },
    reloadFile: {
      path,
      take: () => {
        try {
          const id = readFileSync(path, "utf8").trim();
          rmSync(path, { force: true });
          return id || undefined;
        } catch {
          return undefined;
        }
      },
    },
    onChild: (child) => {
      current = child;
      void child.exited.then(() => {
        current = undefined;
      });
    },
  });
  installer?.stop();
  return code;
}
