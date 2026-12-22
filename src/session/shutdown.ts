/**
 * The one shutdown path for q, Ctrl+C twice, SIGTERM, SIGHUP, SIGBREAK (win32),
 * uncaughtException and unhandledRejection: end every session (cancel the turn, then stop its
 * adapter with `killTree`), flush, restore the terminal, exit. It runs once, and a hung step cannot hold up the exit.
 */

export interface ShutdownDeps {
  controllers(): Array<{ shutdown(): Promise<void> }>;
  /** Persistence flushes. */
  flushers?: Array<() => void | Promise<void>>;
  /** Restores the terminal (OpenTUI renderer.destroy(), then its `closed`, before exit). */
  destroyRenderer?: () => void | Promise<void>;
  /**
   * Stops what outlives the tabs (the model server). Starts with the sessions, runs beside them, and
   * is awaited last, after the terminal is restored, for at most `servicesDeadlineMs` from the start.
   */
  stopServices?: () => void | Promise<void>;
  exit(code: number): void;
  /** Where to print a crash once the terminal is restored. */
  report?: (message: string) => void;
  /** Upper bound on waiting for sessions; covers cancel timeout + TERM grace. */
  deadlineMs?: number;
  /** Upper bound on `stopServices`: the server's TERM grace (5 s) plus the KILL and cleanup. */
  servicesDeadlineMs?: number;
}

export interface Shutdown {
  run(code?: number, error?: unknown): Promise<void>;
  /** Resolves when a shutdown has finished. */
  readonly done: Promise<void>;
  install(proc?: NodeJS.Process, platform?: NodeJS.Platform): () => void;
  /** "armed" on the first press; "exiting" when a second press lands within 2s. */
  pressCtrlC(now?: number): "armed" | "exiting";
}

const CTRL_C_WINDOW_MS = 2000;
const DEFAULT_DEADLINE_MS = 4000;
const DEFAULT_SERVICES_DEADLINE_MS = 7000;

export function createShutdown(deps: ShutdownDeps): Shutdown {
  let running: Promise<void> | undefined;
  let finish: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let armedAt: number | undefined;

  const run = (code = 0, error?: unknown): Promise<void> => {
    running ??= (async () => {
      const startedAt = Date.now();
      const services = (async () => {
        try {
          await deps.stopServices?.();
        } catch {
          // A server that won't stop must not keep Rig from exiting.
        }
      })();
      const sessions = Promise.allSettled(deps.controllers().map((c) => c.shutdown()));
      await Promise.race([sessions, Bun.sleep(deps.deadlineMs ?? DEFAULT_DEADLINE_MS)]);
      for (const flush of deps.flushers ?? []) {
        try {
          await flush();
        } catch {
          // A failed flush must not keep Rig from exiting.
        }
      }
      try {
        await Promise.race([
          Promise.resolve(deps.destroyRenderer?.()),
          Bun.sleep(deps.deadlineMs ?? DEFAULT_DEADLINE_MS),
        ]);
      } catch {
        // Exit anyway; a broken renderer must not keep Rig alive.
      }
      const left =
        (deps.servicesDeadlineMs ?? DEFAULT_SERVICES_DEADLINE_MS) - (Date.now() - startedAt);
      await Promise.race([services, Bun.sleep(Math.max(0, left))]);
      if (error !== undefined) {
        deps.report?.(`Rig crashed: ${error instanceof Error ? error.message : String(error)}`);
      }
      deps.exit(code);
      finish();
    })();
    return running;
  };

  const pressCtrlC = (now = Date.now()): "armed" | "exiting" => {
    if (armedAt !== undefined && now - armedAt <= CTRL_C_WINDOW_MS) {
      void run();
      return "exiting";
    }
    armedAt = now;
    return "armed";
  };

  const install = (proc: NodeJS.Process = process, platform = process.platform) => {
    // On win32 closing the console window raises SIGHUP (Windows ends the process ~10 s later).
    const handlers: Array<[string, (...args: unknown[]) => void]> = [
      ["SIGTERM", () => void run(143)],
      ["SIGHUP", () => void run(129)],
      ["SIGINT", () => void pressCtrlC()],
      ["uncaughtException", (error) => void run(1, error)],
      ["unhandledRejection", (error) => void run(1, error)],
    ];
    // Ctrl+Break; the signal exists only on win32 (21).
    if (platform === "win32") handlers.push(["SIGBREAK", () => void run(149)]);
    for (const [event, handler] of handlers) proc.on(event, handler);
    return () => {
      for (const [event, handler] of handlers) proc.off(event, handler);
    };
  };

  return { run, done, install, pressCtrlC };
}
