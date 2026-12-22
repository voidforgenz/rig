/**
 * The adapter child process. One per session. It is spawned so terminate() also
 * reaches the `claude` runtime and helpers it starts (`platform/kill.ts`). Stderr is kept
 * as a short in-memory tail for failure banners, and written to a file only when a debug path is given.
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import { killTree, spawnOptions } from "../platform/kill.ts";
import { selfCommand } from "../platform/self.ts";

export interface ExitInfo {
  code: number | null;
  signal: string | null;
  /** Set when the process could not be started at all. */
  error?: string;
}

export interface AdapterProcess {
  readonly stdin: WritableStream<Uint8Array>;
  readonly stdout: ReadableStream<Uint8Array>;
  readonly exited: Promise<ExitInfo>;
  stderrTail(): string[];
  /**
   * Stops the child and what it started (`killTree`): on darwin and linux SIGTERM to the group,
   * SIGKILL to whatever is left after `graceMs`. On win32 stdin is closed, then after `graceMs`
   * `taskkill /T /F` if it still runs; each wait is bounded and a failed stop goes to the stderr
   * tail. Safe to call twice.
   */
  terminate(graceMs?: number): Promise<void>;
}

export interface SpawnOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string | undefined>;
  tailLines?: number;
  debugLogPath?: string;
  platform?: NodeJS.Platform;
}

export const DEFAULT_GRACE_MS = 2000;

/** The pinned claude-agent-acp: Rig itself in adapter mode (`acp/adapter-mode.ts`). */
export function adapterCommand(): {
  command: string;
  args: string[];
  env: Record<string, string>;
} {
  return { ...selfCommand(), env: { RIG_ADAPTER: "1" } };
}

/**
 * Rig's control variables (`app/supervisor.ts`). The adapter passes its env on to Claude Code's tool
 * commands, so a `rig` started there would see RIG_SUPERVISED and skip its supervisor and preflight.
 */
const RIG_CONTROL = ["RIG_SUPERVISED", "RIG_RELOAD_FILE", "RIG_RESTORE_RUN"];

/** The env for an adapter: `env` without Rig's control variables. User settings such as RIG_HOME stay. */
export function adapterEnv(
  env: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const out = { ...env };
  for (const name of RIG_CONTROL) delete out[name];
  return out;
}

export function spawnProcess(opts: SpawnOptions): AdapterProcess {
  const tailLines = opts.tailLines ?? 200;
  const tail: string[] = [];
  let partial = "";

  const child = spawn(opts.command, opts.args, {
    cwd: opts.cwd,
    env: opts.env,
    stdio: ["pipe", "pipe", "pipe"],
    ...spawnOptions(opts.platform),
  });

  let exitInfo: ExitInfo | undefined;
  const exited = new Promise<ExitInfo>((resolve) => {
    child.once("error", (error) => {
      exitInfo ??= { code: null, signal: null, error: error.message };
      resolve(exitInfo);
    });
    child.once("exit", (code, signal) => {
      exitInfo ??= { code, signal };
      resolve(exitInfo);
    });
  });

  child.stderr.setEncoding("utf8");
  const keep = (lines: string[]) => {
    tail.push(...lines);
    if (tail.length > tailLines) tail.splice(0, tail.length - tailLines);
  };
  child.stderr.on("data", (chunk: string) => {
    if (opts.debugLogPath) appendFileSync(opts.debugLogPath, chunk);
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    keep(lines);
  });
  /** Rig's own line about this child, beside its stderr. */
  const note = (message: string) => {
    if (opts.debugLogPath) appendFileSync(opts.debugLogPath, `${message}\n`);
    keep([message]);
  };
  // A write to a dead child must not crash Rig; the exit is reported through `exited`.
  child.stdin.on("error", () => {});

  let terminating: Promise<void> | undefined;
  const terminate = (graceMs = DEFAULT_GRACE_MS): Promise<void> => {
    terminating ??= (async () => {
      if (child.pid === undefined || exitInfo?.error) {
        await exited;
        return;
      }
      await killTree({ pid: child.pid, exited, closeStdin: () => child.stdin.end() }, graceMs, {
        platform: opts.platform,
        note,
      });
    })();
    return terminating;
  };

  return {
    stdin: Writable.toWeb(child.stdin) as WritableStream<Uint8Array>,
    stdout: Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    exited,
    stderrTail: () => (partial ? [...tail, partial].slice(-tailLines) : tail.slice()),
    terminate,
  };
}
