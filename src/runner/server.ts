/**
 * The `llama-server` process. The server runs detached
 * in router mode on 127.0.0.1 and outlives a `/reload`; `<rig home>/runner/state.json` records its
 * pid, port, key, preset fingerprint and binary tag so the next Rig attaches to it instead of starting
 * another. A server that is gone, unhealthy, or started from another preset or binary is stopped and
 * replaced. Attaching proves the key: `/health` is public on b12110, so the check is `GET /models`
 * with the recorded key. A watch restarts a dead server
 * with backoff and gives up ("stopped") after 3 failures in a row.
 *
 * One port and one key per Rig run: the first start or attach fixes them, and every later start in
 * this process (a crash restart, a new preset) reuses both, so clients holding the base URL and key
 * keep working. Only when another program holds the port (found before the spawn, or by the
 * server's bind error in its log) does a restart move to a new port, keeping the key; its `ready`
 * event carries the new base URL.
 *
 * The key is a secret (critical area): a fresh random value for a Rig run with no
 * server to attach to, handed to the server only through the `LLAMA_API_KEY` environment variable
 * (never argv), stored only in the state file, which is created with mode 0600. It never goes into
 * a log line or an error message: failure reasons come from the server's log and are scrubbed of
 * every key this process has seen.
 */
import { spawn as spawnChild } from "node:child_process";
import { randomBytes } from "node:crypto";
import { closeSync, openSync } from "node:fs";
import { mkdir, open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { connect, createServer as createNetServer } from "node:net";
import { basename, join } from "node:path";
import { z } from "zod";
import { LLAMA_PIN } from "./binary.ts";
import { fingerprint } from "./presets.ts";

export interface SpawnRequest {
  command: string;
  args: string[];
  env: Record<string, string | undefined>;
  /** stdout and stderr are appended here. */
  logPath: string;
}

export interface ServerDeps {
  /** Starts the process detached (its own process group, not tied to Rig's lifetime). */
  spawn?: (request: SpawnRequest) => { pid: number };
  /** True while `pid` is a live (not zombie) `llama-server`; a reused pid counts as gone. */
  pidAlive?: (pid: number) => boolean;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  fetch?: typeof fetch;
  /** A free TCP port on 127.0.0.1. */
  findPort?: () => Promise<number>;
  /** True when something listens on, or holds, this port on 127.0.0.1. */
  portInUse?: (port: number) => Promise<boolean>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface ServerTiming {
  /** How long a new server has to answer `/health`. */
  healthDeadlineMs: number;
  healthPollMs: number;
  /** Per `/health` request. */
  healthTimeoutMs: number;
  /** Between watch checks. */
  watchMs: number;
  /** Watch checks in a row with no `/health` answer before the server counts as dead. */
  healthMisses: number;
  /** TERM to KILL. */
  graceMs: number;
  /** A restarted server that dies sooner than this counts as a failed restart. */
  stableMs: number;
  /** Wait before restart attempt n (the last value repeats). */
  backoffMs: readonly number[];
  /** Failed attempts in a row before giving up. */
  maxFailures: number;
}

export const DEFAULT_TIMING: ServerTiming = {
  healthDeadlineMs: 60_000,
  healthPollMs: 250,
  healthTimeoutMs: 2_000,
  watchMs: 5_000,
  healthMisses: 3,
  graceMs: 5_000,
  stableMs: 60_000,
  backoffMs: [1_000, 5_000, 15_000],
  maxFailures: 3,
};

export interface ServerOptions {
  /** Rig's home (`~/.rig`, or RIG_HOME); see `rigHome` in app/boot.tsx. */
  home: string;
  /** Binary release tag recorded in the state file; defaults to the pinned one. */
  tag?: string;
  deps?: ServerDeps;
  timing?: Partial<ServerTiming>;
}

export interface StartRequest {
  /** Path of `llama-server`. */
  binary: string;
  /** The router preset INI (`presets.ts`). */
  presetText: string;
}

export interface Endpoint {
  baseUrl: string;
  key: string;
  pid: number;
  port: number;
}

export type ServerEvent =
  | { kind: "starting" }
  | { kind: "ready"; endpoint: Endpoint }
  | { kind: "stopped"; reason: string };

export interface Server {
  /** One try: attach to a matching live server, else replace it with a new one. */
  attachOrStart(request: StartRequest): Promise<Endpoint & { attached: boolean }>;
  /**
   * Attach or start with up to `maxFailures` tries, then watch the server and restart it when it
   * dies. Rejects (after a `stopped` event) when every try fails. Calling it again replaces the
   * request, e.g. after the preset changed.
   */
  start(request: StartRequest): Promise<Endpoint>;
  subscribe(fn: (event: ServerEvent) => void): () => void;
  /** TERM, then KILL after the grace period; removes the state file. Ends the watch. */
  stop(): Promise<void>;
}

export class ServerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerError";
  }
}

/** The server could not bind its port. */
class BindError extends ServerError {}

export function serverPaths(home: string): {
  dir: string;
  state: string;
  preset: string;
  log: string;
} {
  const dir = join(home, "runner");
  return {
    dir,
    state: join(dir, "state.json"),
    preset: join(dir, "presets.ini"),
    log: join(home, "logs", "llama-server.log"),
  };
}

const stateSchema = z.object({
  pid: z.number().int().positive(),
  port: z.number().int().min(1).max(65_535),
  key: z.string().min(1),
  fingerprint: z.string(),
  tag: z.string(),
});
type ServerState = z.infer<typeof stateSchema>;

const SERVER_NAME = "llama-server";
/** llama-server b12110's log line when the port is taken (`strings libllama-server-impl.dylib`). */
const BIND_FAILED = /couldn't bind HTTP server socket/;
const PORT_CHECK_MS = 1_000;

/** `ps` says whether the pid is a live llama-server: gone, zombie (`Z`) or another program = false. */
function psAlive(pid: number): boolean {
  try {
    const out = Bun.spawnSync(["ps", "-o", "stat=,comm=", "-p", String(pid)]);
    if (!out.success) return false;
    const m = /^\s*(\S+)\s+(.+?)\s*$/.exec(out.stdout.toString());
    if (!m?.[1] || !m[2]) return false;
    return !m[1].startsWith("Z") && basename(m[2]) === SERVER_NAME;
  } catch {
    return false;
  }
}

/** Signals the process group the detached server leads (router children included), else the pid. */
function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Already gone.
    }
  }
}

function spawnDetached(request: SpawnRequest): { pid: number } {
  const fd = openSync(request.logPath, "a");
  try {
    const child = spawnChild(request.command, request.args, {
      detached: true,
      stdio: ["ignore", fd, fd],
      env: request.env,
    });
    // A start failure shows up as a missing pid here; the async error event adds nothing.
    child.on("error", () => {});
    child.unref();
    if (child.pid === undefined) throw new ServerError(`could not start ${request.command}`);
    return { pid: child.pid };
  } finally {
    closeSync(fd);
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      const port = typeof address === "object" && address ? address.port : 0;
      probe.close(() => (port ? resolve(port) : reject(new Error("no free port"))));
    });
  });
}

/** A connection that succeeds, or a bind that fails, means the port is taken. */
function portTaken(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.setTimeout(PORT_CHECK_MS, () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      socket.destroy();
      const probe = createNetServer();
      probe.once("error", () => resolve(true));
      probe.listen({ port, host: "127.0.0.1", exclusive: true }, () =>
        probe.close(() => resolve(false)),
      );
    });
  });
}

const LOG_TAIL_BYTES = 8_192;
const REASON_MAX = 300;
const HEX64 = /[0-9a-f]{64}/gi;

/** The last non-empty line of a log, read from its tail only (the log is appended forever). */
async function lastLogLine(path: string): Promise<string | undefined> {
  try {
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      const length = Math.min(size, LOG_TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      await file.read(buffer, 0, length, size - length);
      const lines = buffer.toString("utf8").split(/\r?\n/);
      return lines.map((l) => l.trim()).findLast((l) => l.length > 0);
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

export function createServer(opts: ServerOptions): Server {
  const deps = opts.deps ?? {};
  const doSpawn = deps.spawn ?? spawnDetached;
  const pidAlive = deps.pidAlive ?? psAlive;
  const kill = deps.kill ?? killGroup;
  const doFetch = deps.fetch ?? fetch;
  const findPort = deps.findPort ?? freePort;
  const portInUse = deps.portInUse ?? portTaken;
  const sleep = deps.sleep ?? ((ms: number) => Bun.sleep(ms));
  const now = deps.now ?? Date.now;
  const timing: ServerTiming = { ...DEFAULT_TIMING, ...opts.timing };
  const tag = opts.tag ?? LLAMA_PIN.tag;
  const paths = serverPaths(opts.home);

  const listeners = new Set<(event: ServerEvent) => void>();
  const emit = (event: ServerEvent) => {
    for (const fn of listeners) fn(event);
  };
  /** Every key this process has generated or read, so none can leak into a reason. */
  const keys = new Set<string>();
  const scrub = (text: string): string => {
    let out = text;
    for (const key of keys) out = out.replaceAll(key, "[key]");
    out = out.replace(HEX64, "[key]");
    return out.length > REASON_MAX ? `${out.slice(0, REASON_MAX)}…` : out;
  };
  const describe = (error: unknown) =>
    scrub(error instanceof Error ? error.message : String(error));

  /** Bumped by stop() and each new start, ending the watch and in-flight tries that belong to it. */
  let generation = 0;
  let closed = false;
  let current: Endpoint | undefined;
  /** The latest pid spawned, so stop() reaches a server still coming up. */
  let pending: number | undefined;
  let failures = 0;
  let readyAt = 0;
  let restarted = false;
  /** This run's port and key, fixed by the first start or attach. */
  let fixed: { port: number; key: string } | undefined;

  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn);
    chain = run.catch(() => {});
    return run;
  };

  const readState = async (): Promise<ServerState | undefined> => {
    try {
      const parsed = stateSchema.safeParse(JSON.parse(await readFile(paths.state, "utf8")));
      if (!parsed.success) return undefined;
      keys.add(parsed.data.key);
      return parsed.data;
    } catch {
      return undefined;
    }
  };

  /** Written to a fresh file created 0600, then renamed over the old one: never readable by others. */
  const writeState = async (state: ServerState): Promise<void> => {
    await mkdir(paths.dir, { recursive: true, mode: 0o700 });
    const tmp = `${paths.state}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
    const file = await open(tmp, "wx", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(state)}\n`);
    } finally {
      await file.close();
    }
    await rename(tmp, paths.state);
  };

  const removeState = () => rm(paths.state, { force: true });

  /** The status of a GET, or undefined when nothing answered in time. */
  const statusOf = async (url: string, key?: string): Promise<number | undefined> => {
    try {
      const response = await doFetch(url, {
        headers: key === undefined ? {} : { authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(timing.healthTimeoutMs),
      });
      await response.body?.cancel().catch(() => {});
      return response.status;
    } catch {
      return undefined;
    }
  };
  /** `/health` needs no key. */
  const healthy = async (port: number): Promise<boolean> =>
    (await statusOf(`http://127.0.0.1:${port}/health`)) === 200;
  /** `/models` answers only with the server's key: the proof a key belongs to this server. */
  const keyStatus = (port: number, key: string) => statusOf(`http://127.0.0.1:${port}/models`, key);

  const terminate = async (pid: number): Promise<void> => {
    if (!pidAlive(pid)) return;
    kill(pid, "SIGTERM");
    const deadline = now() + timing.graceMs;
    while (pidAlive(pid) && now() < deadline) await sleep(100);
    if (pidAlive(pid)) kill(pid, "SIGKILL");
  };

  /** Stops a server that didn't come up; the reason is its last log line, else `fallback`. */
  const failStart = async (pid: number, fallback: string, fromLog = true): Promise<never> => {
    await terminate(pid);
    await removeState();
    const line = fromLog ? await lastLogLine(paths.log) : undefined;
    const reason = scrub(line ?? fallback);
    throw line && BIND_FAILED.test(line) ? new BindError(reason) : new ServerError(reason);
  };

  const once = async (request: StartRequest): Promise<Endpoint & { attached: boolean }> => {
    const presetPrint = fingerprint(request.presetText);
    const old = await readState();
    if (old && pidAlive(old.pid)) {
      if (
        old.fingerprint === presetPrint &&
        old.tag === tag &&
        (await keyStatus(old.port, old.key)) === 200
      ) {
        fixed = { port: old.port, key: old.key };
        return { ...endpointOf(old), attached: true };
      }
      await terminate(old.pid);
    }
    await removeState();
    if (closed) throw new ServerError("stopped");

    const key = fixed?.key ?? randomBytes(32).toString("hex");
    keys.add(key);
    await mkdir(paths.dir, { recursive: true, mode: 0o700 });
    await mkdir(join(opts.home, "logs"), { recursive: true });
    await writeFile(paths.preset, request.presetText);

    let endpoint: Endpoint;
    if (!fixed) {
      endpoint = await launch(request, presetPrint, await findPort(), key);
    } else {
      const taken = await portInUse(fixed.port);
      try {
        endpoint = await launch(request, presetPrint, taken ? await findPort() : fixed.port, key);
      } catch (error) {
        // Another program took the port between the check and the bind: move, keeping the key.
        if (taken || !(error instanceof BindError) || closed) throw error;
        endpoint = await launch(request, presetPrint, await findPort(), key);
      }
    }
    fixed = { port: endpoint.port, key };
    return { ...endpoint, attached: false };
  };

  /** Spawns a server on `port` with `key` and waits until it answers and accepts the key. */
  const launch = async (
    request: StartRequest,
    presetPrint: string,
    port: number,
    key: string,
  ): Promise<Endpoint> => {
    const args = [
      "--models-preset",
      paths.preset,
      "--models-max",
      "1",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--no-webui",
      "--sleep-idle-seconds",
      "600",
    ];
    let pid: number;
    try {
      ({ pid } = doSpawn({
        command: request.binary,
        args,
        env: { ...process.env, LLAMA_API_KEY: key },
        logPath: paths.log,
      }));
    } catch (error) {
      throw new ServerError(describe(error));
    }
    pending = pid;
    // Recorded before the health wait, so a Rig that dies now still leaves the pid to clean up.
    await writeState({ pid, port, key, fingerprint: presetPrint, tag });

    const deadline = now() + timing.healthDeadlineMs;
    for (;;) {
      if (closed) return failStart(pid, "stopped");
      if (!pidAlive(pid)) return failStart(pid, `${SERVER_NAME} exited while starting`);
      if (await healthy(port)) {
        const status = await keyStatus(port, key);
        if (status === 200) break;
        if (status === 401) return failStart(pid, `${SERVER_NAME} refused its key`, false);
      }
      if (now() >= deadline) {
        return failStart(
          pid,
          `${SERVER_NAME} did not answer within ${Math.round(timing.healthDeadlineMs / 1000)} s`,
        );
      }
      await sleep(timing.healthPollMs);
    }
    return endpointOf({ pid, port, key });
  };

  const stopWith = async (reason: string): Promise<never> => {
    current = undefined;
    emit({ kind: "stopped", reason });
    throw new ServerError(reason);
  };

  /** Tries until ready or `maxFailures` in a row; then watches. Runs inside `serial`. */
  const bringUp = async (request: StartRequest, afterCrash: boolean): Promise<Endpoint> => {
    const mine = generation;
    let lastReason = `${SERVER_NAME} failed to start`;
    for (let attempt = 0; ; attempt++) {
      emit({ kind: "starting" });
      if (afterCrash || attempt > 0) {
        const wait = timing.backoffMs[Math.min(failures, timing.backoffMs.length - 1)] ?? 0;
        await sleep(wait);
      }
      if (mine !== generation || closed) throw new ServerError("stopped");
      try {
        const { attached: _, ...endpoint } = await once(request);
        if (mine !== generation || closed) throw new ServerError("stopped");
        current = endpoint;
        readyAt = now();
        restarted = afterCrash || attempt > 0;
        emit({ kind: "ready", endpoint });
        watch(request, mine, endpoint);
        return endpoint;
      } catch (error) {
        if (mine !== generation || closed) throw error;
        lastReason = describe(error);
        failures++;
        if (failures >= timing.maxFailures) return stopWith(lastReason);
      }
    }
  };

  const watch = (request: StartRequest, mine: number, endpoint: Endpoint): void => {
    void (async () => {
      let misses = 0;
      while (mine === generation) {
        await sleep(timing.watchMs);
        if (mine !== generation) return;
        let dead = !pidAlive(endpoint.pid);
        if (!dead) {
          if (await healthy(endpoint.port)) misses = 0;
          else dead = ++misses >= timing.healthMisses;
        }
        if (mine !== generation) return;
        if (dead) {
          void serial(() => recover(request, mine, endpoint)).catch(() => {});
          return;
        }
      }
    })();
  };

  const recover = async (request: StartRequest, mine: number, dead: Endpoint): Promise<void> => {
    if (mine !== generation || closed) return;
    generation++;
    current = undefined;
    await terminate(dead.pid);
    await removeState();
    // A restarted server that died young is a failed restart; a long-lived one starts the count over.
    failures = restarted && now() - readyAt < timing.stableMs ? failures + 1 : 0;
    if (failures >= timing.maxFailures) {
      const line = await lastLogLine(paths.log);
      await stopWith(scrub(line ?? `${SERVER_NAME} keeps exiting`));
    }
    await bringUp(request, true);
  };

  return {
    attachOrStart: (request) =>
      serial(async () => {
        const result = await once(request);
        const { attached: _, ...endpoint } = result;
        current = endpoint;
        return result;
      }),

    start: (request) =>
      serial(() => {
        generation++;
        closed = false;
        failures = 0;
        return bringUp(request, false);
      }),

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    async stop() {
      closed = true;
      generation++;
      const pids = new Set([current?.pid, pending].filter((p): p is number => p !== undefined));
      current = undefined;
      pending = undefined;
      await Promise.all([...pids].map((pid) => terminate(pid)));
      // Leave a state file that names some other live server alone.
      const left = await readState();
      if (!left || pids.has(left.pid) || !pidAlive(left.pid)) await removeState();
    },
  };
}

function endpointOf(s: { pid: number; port: number; key: string }): Endpoint {
  return { baseUrl: `http://127.0.0.1:${s.port}`, key: s.key, pid: s.pid, port: s.port };
}
