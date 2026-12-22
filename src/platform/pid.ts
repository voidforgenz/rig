/** Whether the process that wrote down its pid is still the one running under it. */

/** How far a process start may trail the run's own clock reading: `etime` has 1s steps. */
const START_SLACK_MS = 2_000;

/**
 * True when process `pid` exists and started no later than the run did (`startedAt`, ms). A process
 * that started after the run is the OS reusing a dead run's pid (a crash, a reboot), so the run is
 * over. When `ps` can't say, an existing pid counts as alive.
 */
export function pidAlive(
  pid: number,
  startedAt: number,
  elapsedSeconds: (pid: number) => number | undefined = (p) => psElapsed(p),
  now: () => number = Date.now,
): boolean {
  try {
    process.kill(pid, 0);
  } catch (error) {
    // EPERM means it exists but isn't ours.
    if ((error as NodeJS.ErrnoException).code !== "EPERM") return false;
  }
  const elapsed = elapsedSeconds(pid);
  if (elapsed === undefined) return true;
  return now() - elapsed * 1000 <= startedAt + START_SLACK_MS;
}

/**
 * Seconds since the process started, from `ps -o etime=` (macOS and Linux). None on win32: it has no
 * `ps`, and one on PATH from Git Bash or Cygwin numbers processes its own way, so its answer could
 * call a live run dead. With no answer an existing pid counts as alive, which never offers a live run.
 */
export function psElapsed(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): number | undefined {
  if (platform === "win32") return undefined;
  try {
    const out = Bun.spawnSync(["ps", "-o", "etime=", "-p", String(pid)]);
    return out.success ? parseEtime(out.stdout.toString()) : undefined;
  } catch {
    return undefined;
  }
}

/** `[[dd-]hh:]mm:ss` to seconds. */
export function parseEtime(text: string): number | undefined {
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!m) return undefined;
  const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = m;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}
