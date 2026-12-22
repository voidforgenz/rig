/**
 * Stand-ins for the detached `llama-server` process in runner tests: `spawn` starts a fake
 * llama-server (`fake-llama-server.ts`) on the `--port` the args name, with the `LLAMA_API_KEY` the
 * env carries, and hands out made-up pids that `pidAlive` and `kill` track. Failure modes: a spawn
 * that dies at once after logging a line (`failNext`), a process that never answers health
 * (`unhealthyNext`), one that answers health but refuses its own key (`badKeyNext`), one that ignores
 * SIGTERM (`stubborn`), and a port another program holds: the spawn logs llama-server's bind error
 * and exits. Also a virtual clock whose `sleep` advances time without waiting.
 */
import { appendFileSync } from "node:fs";
import type { SpawnRequest } from "../../src/runner/server.ts";
import { type FakeLlamaServer, fakeLlamaServer } from "./fake-llama-server.ts";

export interface FakeProcess {
  pid: number;
  request: SpawnRequest;
  alive: boolean;
  server?: FakeLlamaServer;
  stubborn: boolean;
}

export interface FakeLlamaProcesses {
  spawned: FakeProcess[];
  kills: Array<{ pid: number; signal: string }>;
  /** The next this-many spawns log `failLine` and exit at once. */
  failNext: number;
  /** Logged by a failing spawn; `{key}` is replaced by the key the spawn was given. */
  failLine: string;
  /** The next this-many spawns stay alive but never answer. */
  unhealthyNext: number;
  /** The next this-many spawns answer `/health` but 401 their own key. */
  badKeyNext: number;
  /** The next spawn ignores SIGTERM. */
  stubbornNext: boolean;
  spawn(request: SpawnRequest): { pid: number };
  pidAlive(pid: number): boolean;
  kill(pid: number, signal: NodeJS.Signals): void;
  /** A live pid with nothing listening, e.g. a stale state file's server that hung. */
  adopt(pid: number): void;
  /** The process dies on its own. */
  crash(pid: number): void;
  latest(): FakeProcess;
  stopAll(): void;
}

function argAfter(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : undefined;
}

export function fakeLlamaProcesses(): FakeLlamaProcesses {
  const byPid = new Map<number, FakeProcess>();
  let nextPid = 70_000;
  const die = (p: FakeProcess) => {
    p.alive = false;
    p.server?.stop();
    p.server = undefined;
  };
  const self: FakeLlamaProcesses = {
    spawned: [],
    kills: [],
    failNext: 0,
    failLine: "error: failed to bind",
    unhealthyNext: 0,
    badKeyNext: 0,
    stubbornNext: false,
    spawn(request) {
      const pid = nextPid++;
      const p: FakeProcess = { pid, request, alive: true, stubborn: self.stubbornNext };
      self.stubbornNext = false;
      byPid.set(pid, p);
      self.spawned.push(p);
      appendFileSync(request.logPath, `main: fake llama-server pid ${pid}\n`);
      if (self.failNext > 0) {
        self.failNext--;
        const key = request.env.LLAMA_API_KEY ?? "";
        appendFileSync(request.logPath, `${self.failLine.replaceAll("{key}", key)}\n\n`);
        p.alive = false;
      } else if (self.unhealthyNext > 0) {
        self.unhealthyNext--;
      } else {
        const port = Number(argAfter(request.args, "--port"));
        let key = request.env.LLAMA_API_KEY;
        if (self.badKeyNext > 0) {
          self.badKeyNext--;
          key = `not-${key}`;
        }
        try {
          p.server = fakeLlamaServer({ key, port });
        } catch {
          appendFileSync(
            request.logPath,
            `start: couldn't bind HTTP server socket, hostname: 127.0.0.1, port: ${port}\n`,
          );
          p.alive = false;
        }
      }
      return { pid };
    },
    pidAlive: (pid) => byPid.get(pid)?.alive ?? false,
    kill(pid, signal) {
      self.kills.push({ pid, signal });
      const p = byPid.get(pid);
      if (p && !(p.stubborn && signal === "SIGTERM")) die(p);
    },
    adopt(pid) {
      byPid.set(pid, {
        pid,
        request: { command: "", args: [], env: {}, logPath: "" },
        alive: true,
        stubborn: false,
      });
    },
    crash(pid) {
      const p = byPid.get(pid);
      if (p) die(p);
    },
    latest() {
      const p = self.spawned.at(-1);
      if (!p) throw new Error("nothing spawned");
      return p;
    },
    stopAll() {
      for (const p of byPid.values()) die(p);
    },
  };
  return self;
}

export interface VirtualClock {
  now(): number;
  /** Advances the clock by `ms` and yields briefly to real I/O. */
  sleep(ms: number): Promise<void>;
}

export function virtualClock(): VirtualClock {
  let t = 1_000_000;
  return {
    now: () => t,
    async sleep(ms) {
      t += ms;
      await Bun.sleep(1);
    },
  };
}

/** Polls `check` (real time) until it holds; fails the test after `ms`. */
export async function waitFor(check: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("waitFor: timed out");
    await Bun.sleep(2);
  }
}
