/**
 * Stopping a child and everything it started. darwin and linux: the child leads its own process
 * group (`detached`), so TERM goes to the group and KILL to whatever is left after the grace. win32
 * has no process groups and no TERM a child can handle: the child shares Rig's console, its window
 * hidden; stopping closes its stdin (the adapter exits on EOF), waits the grace, then `taskkill /T /F`
 * ends the tree if the child is still running. Every wait on win32 is bounded by the grace.
 *
 * Not reached on win32: anything left behind by a child that exits by itself on stdin close. There is
 * no Job Object and its pid may already be reused, so nothing sweeps those; check by hand.
 */

export interface TreeChild {
  readonly pid: number;
  /** Resolves when the child has exited. */
  readonly exited: Promise<unknown>;
  closeStdin(): void;
}

export interface KillDeps {
  platform?: NodeJS.Platform;
  /** `process.kill`. */
  kill?(pid: number, signal: NodeJS.Signals | 0): void;
  /** Starts a command; `exited` resolves with its exit code, -1 when it could not start. */
  run?(cmd: string, args: string[]): { exited: Promise<number>; kill(): void };
  /** Where a stop that went wrong is recorded (the adapter's stderr tail and debug log). */
  note?(message: string): void;
}

/** How to spawn a child that `killTree` can stop. */
export function spawnOptions(
  platform: NodeJS.Platform = process.platform,
): { detached: true } | { windowsHide: true } {
  // On win32 `detached` would give the child a console window of its own.
  return platform === "win32" ? { windowsHide: true } : { detached: true };
}

/**
 * Stops `child` and what it started within about `graceMs`; resolves once it has exited. On win32 it
 * also resolves when the bounded waits run out, after a note.
 */
export async function killTree(child: TreeChild, graceMs: number, d: KillDeps = {}): Promise<void> {
  const kill = d.kill ?? ((pid, signal) => process.kill(pid, signal));
  if ((d.platform ?? process.platform) === "win32") {
    await killWindowsTree(child, graceMs, kill, d.run ?? runQuiet, d.note ?? (() => {}));
    return;
  }
  /** Signal 0 only checks whether anything in the group is still alive. */
  const signalGroup = (signal: NodeJS.Signals | 0): boolean => {
    try {
      kill(-child.pid, signal);
      return true;
    } catch {
      return false; // ESRCH: nothing left in the group
    }
  };
  signalGroup("SIGTERM");
  const deadline = Date.now() + graceMs;
  // Wait for the leader, then give the rest of the group the remaining grace.
  await Promise.race([child.exited, Bun.sleep(graceMs)]);
  while (Date.now() < deadline && signalGroup(0)) {
    await Bun.sleep(25);
  }
  signalGroup("SIGKILL");
  await child.exited;
}

/**
 * The sweep runs only while the child has not exited: until its exit is seen, Rig holds its process
 * handle, so the pid is still the child's. Once it has exited, the pid may be reused by an unrelated
 * process, and `taskkill /T` cannot reach a dead process's children anyway.
 */
async function killWindowsTree(
  child: TreeChild,
  graceMs: number,
  kill: NonNullable<KillDeps["kill"]>,
  run: NonNullable<KillDeps["run"]>,
  note: NonNullable<KillDeps["note"]>,
): Promise<void> {
  let gone = false;
  void child.exited.then(() => {
    gone = true;
  });
  const waitExit = () => Promise.race([child.exited, Bun.sleep(graceMs)]);
  child.closeStdin();
  await waitExit();
  if (gone) return;
  const args = ["/T", "/F", "/PID", String(child.pid)];
  const taskkill = run("taskkill", args);
  const code = await Promise.race([taskkill.exited, Bun.sleep(graceMs).then(() => undefined)]);
  if (code === undefined) taskkill.kill();
  // A failure after the child exited is the usual "not found": not an error.
  if (code !== 0 && !gone) {
    const why =
      code === undefined ? `did not finish in ${graceMs} ms` : `failed (exit code ${code})`;
    note(`rig: taskkill ${args.join(" ")} ${why}`);
    try {
      kill(child.pid, "SIGKILL"); // TerminateProcess, the child alone
    } catch {
      // already gone, or not ours to end: the wait below says which
    }
  }
  await waitExit();
  if (!gone) note(`rig: process ${child.pid} did not exit; it may still be running`);
}

function runQuiet(cmd: string, args: string[]): { exited: Promise<number>; kill(): void } {
  try {
    const proc = Bun.spawn([cmd, ...args], {
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    return { exited: proc.exited, kill: () => proc.kill() };
  } catch {
    return { exited: Promise.resolve(-1), kill: () => {} };
  }
}
