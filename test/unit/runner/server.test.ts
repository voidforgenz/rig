import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fingerprint } from "../../../src/runner/presets.ts";
import {
  createServer,
  type Server,
  type ServerDeps,
  type ServerEvent,
  serverPaths,
} from "../../../src/runner/server.ts";
import {
  type FakeLlamaProcesses,
  fakeLlamaProcesses,
  virtualClock,
  waitFor,
} from "../../support/fake-llama-process.ts";

const BINARY = "/opt/llama/llama-server";
const PRESET_A = "version = 1\n\n[*]\nflash-attn = on\n";
const PRESET_B = "version = 1\n\n[*]\nflash-attn = off\n";

let home: string;
let procs: FakeLlamaProcesses;
const servers: Server[] = [];

function make(
  clock: { now(): number; sleep(ms: number): Promise<void> } = virtualClock(),
  extra: Partial<ServerDeps> = {},
): Server {
  const server = createServer({
    home,
    tag: "b1",
    deps: {
      spawn: procs.spawn,
      pidAlive: procs.pidAlive,
      kill: procs.kill,
      sleep: clock.sleep,
      now: clock.now,
      ...extra,
    },
  });
  servers.push(server);
  return server;
}

const paths = () => serverPaths(home);
const readState = () => JSON.parse(readFileSync(paths().state, "utf8"));
const portArg = (args: string[]) => Number(args[args.indexOf("--port") + 1]);
/** Another program listening on `port`, as llama-server would (127.0.0.1). */
const occupy = (port: number) => {
  const other = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("other") });
  blockers.push(other);
};
const blockers: Array<{ stop(force?: boolean): void }> = [];

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "rig-server-"));
  procs = fakeLlamaProcesses();
});
afterEach(async () => {
  for (const s of servers.splice(0)) await s.stop();
  for (const b of blockers.splice(0)) b.stop(true);
  procs.stopAll();
  rmSync(home, { recursive: true, force: true });
});

describe("attachOrStart", () => {
  test("a fresh start spawns detached llama-server with the key only in its env", async () => {
    const ep = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    expect(ep.attached).toBe(false);
    expect(procs.spawned).toHaveLength(1);
    const { request } = procs.latest();
    expect(request.command).toBe(BINARY);
    expect(request.args).toEqual([
      "--models-preset",
      paths().preset,
      "--models-max",
      "1",
      "--host",
      "127.0.0.1",
      "--port",
      String(ep.port),
      "--no-webui",
      "--sleep-idle-seconds",
      "600",
    ]);
    expect(ep.key).toMatch(/^[0-9a-f]{64}$/);
    expect(request.env.LLAMA_API_KEY).toBe(ep.key);
    expect(request.args.join(" ")).not.toContain(ep.key);
    expect(request.logPath).toBe(join(home, "logs", "llama-server.log"));
    expect(readFileSync(paths().preset, "utf8")).toBe(PRESET_A);
    expect(ep.baseUrl).toBe(`http://127.0.0.1:${ep.port}`);
    expect((await fetch(`${ep.baseUrl}/health`)).status).toBe(200);
  });

  test("the state file is created with mode 0600 and records pid, port, key, fingerprint, tag", async () => {
    const ep = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    expect(paths().state).toBe(join(home, "runner", "state.json"));
    expect(statSync(paths().state).mode & 0o777).toBe(0o600);
    expect(readState()).toEqual({
      pid: ep.pid,
      port: ep.port,
      key: ep.key,
      fingerprint: fingerprint(PRESET_A),
      tag: "b1",
    });
  });

  test("each start gets a new random key", async () => {
    const a = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    const b = await make().attachOrStart({ binary: BINARY, presetText: PRESET_B });
    expect(a.key).not.toBe(b.key);
  });

  test("attaches to a live server started from the same preset, without spawning", async () => {
    const first = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    const second = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    expect(second).toEqual({ ...first, attached: true });
    expect(procs.spawned).toHaveLength(1);
    expect(procs.kills).toEqual([]);
  });

  test("a live server that refuses the stored key on /models is replaced, with a new key", async () => {
    const first = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    const stale = "e".repeat(64);
    writeFileSync(paths().state, JSON.stringify({ ...readState(), key: stale }));
    // /health is public, so only /models can tell the key is wrong.
    expect((await fetch(`${first.baseUrl}/health`)).status).toBe(200);
    const second = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    expect(second.attached).toBe(false);
    expect(procs.kills).toContainEqual({ pid: first.pid, signal: "SIGTERM" });
    expect(procs.spawned).toHaveLength(2);
    expect(second.key).not.toBe(stale);
    expect(second.key).not.toBe(first.key);
    expect(readState().key).toBe(second.key);
  });

  test("the attach check sends the key to /models", async () => {
    await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    const fake = procs.latest().server;
    const key = procs.latest().request.env.LLAMA_API_KEY;
    if (!fake) throw new Error("no fake server");
    fake.requests.length = 0;
    const ep = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    expect(ep.attached).toBe(true);
    expect(fake.requests).toContainEqual(
      expect.objectContaining({ path: "/models", auth: `Bearer ${key}` }),
    );
  });

  test("a new server that answers health but refuses its key on /models fails the start", async () => {
    procs.badKeyNext = 1;
    const error = await make()
      .attachOrStart({ binary: BINARY, presetText: PRESET_A })
      .catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toMatch(/key/);
    expect(procs.pidAlive(procs.latest().pid)).toBe(false);
    expect(existsSync(paths().state)).toBe(false);
  });

  test("a different preset stops the running server and starts a new one", async () => {
    const first = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    const second = await make().attachOrStart({ binary: BINARY, presetText: PRESET_B });
    expect(second.attached).toBe(false);
    expect(procs.kills).toContainEqual({ pid: first.pid, signal: "SIGTERM" });
    expect(procs.pidAlive(first.pid)).toBe(false);
    expect(readState().fingerprint).toBe(fingerprint(PRESET_B));
    expect(readFileSync(paths().preset, "utf8")).toBe(PRESET_B);
  });

  test("a different binary tag restarts too", async () => {
    await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    writeFileSync(paths().state, JSON.stringify({ ...readState(), tag: "b0" }));
    const ep = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    expect(ep.attached).toBe(false);
    expect(procs.spawned).toHaveLength(2);
  });

  test("a stale pid that is alive but not answering is stopped, then a new server starts", async () => {
    mkdirSync(paths().dir, { recursive: true });
    procs.adopt(4242);
    const stale = {
      pid: 4242,
      port: 1,
      key: "k".repeat(64),
      fingerprint: fingerprint(PRESET_A),
      tag: "b1",
    };
    writeFileSync(paths().state, JSON.stringify(stale));
    const ep = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    expect(procs.kills).toContainEqual({ pid: 4242, signal: "SIGTERM" });
    expect(ep.attached).toBe(false);
    expect(readState().pid).toBe(ep.pid);
  });

  test("a dead pid in the state file is not signalled", async () => {
    mkdirSync(paths().dir, { recursive: true });
    const stale = { pid: 4243, port: 1, key: "k".repeat(64), fingerprint: "x", tag: "b1" };
    writeFileSync(paths().state, JSON.stringify(stale));
    await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    expect(procs.kills).toEqual([]);
    expect(procs.spawned).toHaveLength(1);
  });

  test("an unreadable state file counts as none", async () => {
    mkdirSync(paths().dir, { recursive: true });
    writeFileSync(paths().state, "{ not json");
    const ep = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    expect(readState().pid).toBe(ep.pid);
  });

  test("a server that never answers health is killed and the start fails", async () => {
    procs.unhealthyNext = 1;
    const server = make();
    await expect(server.attachOrStart({ binary: BINARY, presetText: PRESET_A })).rejects.toThrow();
    expect(procs.pidAlive(procs.latest().pid)).toBe(false);
    expect(existsSync(paths().state)).toBe(false);
  });

  test("a server that exits at once fails with its last log line, key scrubbed", async () => {
    procs.failNext = 1;
    procs.failLine = "error: bad key {key} in config";
    const error = await make()
      .attachOrStart({ binary: BINARY, presetText: PRESET_A })
      .catch((e: unknown) => e as Error);
    const key = procs.latest().request.env.LLAMA_API_KEY ?? "";
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("error: bad key");
    expect((error as Error).message).not.toContain(key);
  });
});

describe("start and watch", () => {
  function record(server: Server): ServerEvent[] {
    const events: ServerEvent[] = [];
    server.subscribe((e) => events.push(e));
    return events;
  }

  test("start reports starting then ready", async () => {
    const server = make();
    const events = record(server);
    const ep = await server.start({ binary: BINARY, presetText: PRESET_A });
    expect(events.map((e) => e.kind)).toEqual(["starting", "ready"]);
    expect(events[1]).toEqual({ kind: "ready", endpoint: ep });
  });

  test("a crashed server is restarted and reported ready again", async () => {
    const server = make();
    const events = record(server);
    const first = await server.start({ binary: BINARY, presetText: PRESET_A });
    procs.crash(first.pid);
    await waitFor(() => events.filter((e) => e.kind === "ready").length === 2);
    const ready = events.at(-1);
    expect(ready?.kind).toBe("ready");
    const ep = ready?.kind === "ready" ? ready.endpoint : undefined;
    expect(ep?.pid).not.toBe(first.pid);
    expect(readState().pid).toBe(ep?.pid);
    expect((await fetch(`${ep?.baseUrl}/health`)).status).toBe(200);
  });

  test("a crash restart reuses the port and the key", async () => {
    const server = make();
    const events = record(server);
    const first = await server.start({ binary: BINARY, presetText: PRESET_A });
    procs.crash(first.pid);
    await waitFor(() => events.filter((e) => e.kind === "ready").length === 2);
    expect(procs.spawned).toHaveLength(2);
    const { request } = procs.latest();
    expect(request.env.LLAMA_API_KEY).toBe(first.key);
    expect(portArg(request.args)).toBe(first.port);
    const ready = events.at(-1);
    expect(ready?.kind === "ready" && ready.endpoint.baseUrl).toBe(first.baseUrl);
    expect(ready?.kind === "ready" && ready.endpoint.key).toBe(first.key);
    expect(readState()).toMatchObject({ port: first.port, key: first.key });
  });

  test("a new preset in the same run keeps the port and the key", async () => {
    const server = make();
    const first = await server.start({ binary: BINARY, presetText: PRESET_A });
    const second = await server.start({ binary: BINARY, presetText: PRESET_B });
    expect(procs.spawned).toHaveLength(2);
    expect(second.pid).not.toBe(first.pid);
    expect(second.port).toBe(first.port);
    expect(second.key).toBe(first.key);
    expect(procs.latest().request.env.LLAMA_API_KEY).toBe(first.key);
  });

  test("an attached server's port and key are kept for a restart", async () => {
    const first = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    const server = make();
    const events = record(server);
    const attached = await server.start({ binary: BINARY, presetText: PRESET_A });
    expect(attached.pid).toBe(first.pid);
    procs.crash(first.pid);
    await waitFor(() => events.filter((e) => e.kind === "ready").length === 2);
    expect(procs.latest().request.env.LLAMA_API_KEY).toBe(first.key);
    expect(portArg(procs.latest().request.args)).toBe(first.port);
  });

  test("a restart whose port another program holds moves to a new port with the same key", async () => {
    const server = make();
    const events = record(server);
    const first = await server.start({ binary: BINARY, presetText: PRESET_A });
    procs.crash(first.pid);
    occupy(first.port);
    await waitFor(() => events.filter((e) => e.kind === "ready").length === 2);
    // The port check caught it before a spawn.
    expect(procs.spawned).toHaveLength(2);
    const { request, pid } = procs.latest();
    expect(request.env.LLAMA_API_KEY).toBe(first.key);
    const port = portArg(request.args);
    expect(port).not.toBe(first.port);
    expect(events.at(-1)).toEqual({
      kind: "ready",
      endpoint: { baseUrl: `http://127.0.0.1:${port}`, key: first.key, pid, port },
    });
    expect(readState()).toMatchObject({ port, key: first.key });
  });

  test("a restart that fails to bind its port moves to a new port with the same key", async () => {
    // The port check misses the other program (e.g. a race); the log's bind error catches it.
    const server = make(virtualClock(), { portInUse: async () => false });
    const events = record(server);
    const first = await server.start({ binary: BINARY, presetText: PRESET_A });
    procs.crash(first.pid);
    occupy(first.port);
    await waitFor(() => events.filter((e) => e.kind === "ready").length === 2);
    expect(procs.spawned).toHaveLength(3);
    const [, refused, moved] = procs.spawned;
    expect(portArg(refused?.request.args ?? [])).toBe(first.port);
    expect(refused?.alive).toBe(false);
    expect(moved?.request.env.LLAMA_API_KEY).toBe(first.key);
    const port = portArg(moved?.request.args ?? []);
    expect(port).not.toBe(first.port);
    const ready = events.at(-1);
    expect(ready?.kind === "ready" && ready.endpoint.baseUrl).toBe(`http://127.0.0.1:${port}`);
    expect(events.some((e) => e.kind === "stopped")).toBe(false);
  });

  test("a server that stops answering health is killed and restarted", async () => {
    const server = make();
    const events = record(server);
    const first = await server.start({ binary: BINARY, presetText: PRESET_A });
    procs.spawned[0]?.server?.stop();
    await waitFor(() => events.filter((e) => e.kind === "ready").length === 2);
    expect(procs.kills).toContainEqual({ pid: first.pid, signal: "SIGTERM" });
  });

  test("three failed restarts in a row stop with the last log line, never the key", async () => {
    const server = make();
    const events = record(server);
    const first = await server.start({ binary: BINARY, presetText: PRESET_A });
    procs.failNext = 3;
    procs.failLine = "llama_model_load: error loading model {key}";
    procs.crash(first.pid);
    await waitFor(() => events.some((e) => e.kind === "stopped"));
    expect(procs.spawned).toHaveLength(4);
    const stopped = events.at(-1);
    expect(stopped?.kind).toBe("stopped");
    const reason = stopped?.kind === "stopped" ? stopped.reason : "";
    expect(reason).toStartWith("llama_model_load: error loading model");
    for (const p of procs.spawned) {
      expect(reason).not.toContain(p.request.env.LLAMA_API_KEY ?? "-");
    }
    expect(existsSync(paths().state)).toBe(false);
  });

  test("a first start that fails three times rejects and reports stopped", async () => {
    procs.failNext = 3;
    const server = make();
    const events = record(server);
    await expect(server.start({ binary: BINARY, presetText: PRESET_A })).rejects.toThrow(
      /failed to bind/,
    );
    expect(procs.spawned).toHaveLength(3);
    expect(events.at(-1)).toEqual({ kind: "stopped", reason: "error: failed to bind" });
  });

  test("one failed start then success is ready", async () => {
    procs.failNext = 1;
    const server = make();
    const ep = await server.start({ binary: BINARY, presetText: PRESET_A });
    expect(procs.spawned).toHaveLength(2);
    expect(readState().pid).toBe(ep.pid);
  });

  test("restarted servers that keep dying young end stopped after three restarts", async () => {
    // Frozen clock: every death lands inside the stability window.
    const server = make({ now: () => 0, sleep: () => Bun.sleep(1) });
    const events = record(server);
    await server.start({ binary: BINARY, presetText: PRESET_A });
    for (let i = 1; i <= 4; i++) {
      procs.crash(procs.latest().pid);
      await waitFor(
        () =>
          events.filter((e) => e.kind === "ready").length === i + 1 ||
          events.some((e) => e.kind === "stopped"),
      );
    }
    expect(events.at(-1)?.kind).toBe("stopped");
    expect(procs.spawned).toHaveLength(4);
  });

  test("a long-lived server that dies starts the failure count over", async () => {
    const server = make();
    const events = record(server);
    await server.start({ binary: BINARY, presetText: PRESET_A });
    for (let i = 1; i <= 5; i++) {
      // The virtual clock runs a minute ahead within a few real milliseconds.
      await Bun.sleep(150);
      procs.crash(procs.latest().pid);
      await waitFor(() => events.filter((e) => e.kind === "ready").length === i + 1);
    }
    expect(events.some((e) => e.kind === "stopped")).toBe(false);
  });
});

describe("stop", () => {
  test("sends TERM, removes the state file and stops watching", async () => {
    const server = make();
    const ep = await server.start({ binary: BINARY, presetText: PRESET_A });
    await server.stop();
    expect(procs.kills).toEqual([{ pid: ep.pid, signal: "SIGTERM" }]);
    expect(existsSync(paths().state)).toBe(false);
    await Bun.sleep(30);
    expect(procs.spawned).toHaveLength(1);
  });

  test("KILLs a server that ignores TERM after the grace period", async () => {
    procs.stubbornNext = true;
    const server = make();
    const ep = await server.start({ binary: BINARY, presetText: PRESET_A });
    await server.stop();
    expect(procs.kills).toEqual([
      { pid: ep.pid, signal: "SIGTERM" },
      { pid: ep.pid, signal: "SIGKILL" },
    ]);
    expect(procs.pidAlive(ep.pid)).toBe(false);
  });

  test("stops an attached server too", async () => {
    const ep = await make().attachOrStart({ binary: BINARY, presetText: PRESET_A });
    const second = make();
    await second.start({ binary: BINARY, presetText: PRESET_A });
    await second.stop();
    expect(procs.pidAlive(ep.pid)).toBe(false);
    expect(existsSync(paths().state)).toBe(false);
  });
});
