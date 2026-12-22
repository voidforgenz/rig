import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BinaryDeps } from "../../../src/runner/binary.ts";
import { RunnerError } from "../../../src/runner/client.ts";
import type { DownloadProgress } from "../../../src/runner/download.ts";
import { DEFAULT_LOCAL_MODEL } from "../../../src/runner/model-id.ts";
import { createModelStore, PINNED_MODELS } from "../../../src/runner/model-store.ts";
import { createRunner, type Runner, type RunnerState } from "../../../src/runner/runner.ts";
import { createServer, serverPaths } from "../../../src/runner/server.ts";
import { type FakeHub, fakeHub } from "../../support/fake-hub.ts";
import {
  type FakeLlamaProcesses,
  fakeLlamaProcesses,
  virtualClock,
  waitFor,
} from "../../support/fake-llama-process.ts";

const OBS = "someone/Observer-GGUF:Q4_K_M";
const LOCAL_A = "someone/Coder-A-GGUF:Q4_K_M";
const LOCAL_B = "someone/Coder-B-GGUF:Q8_0";
const SHA = "d".repeat(64);
const bytes = new Uint8Array(40_000).map((_, i) => i % 251);
const PINNED_LOCAL = PINNED_MODELS[DEFAULT_LOCAL_MODEL] ?? { file: "", sha256: "" };

let hub: FakeHub;
let procs: FakeLlamaProcesses;
let home: string;
let steps: string[];
const runners: Runner[] = [];

function publish(id: string): string {
  const [repo = "", quant = ""] = id.split(":");
  const file = `${repo.split("/")[1]}-${quant}.gguf`;
  hub.manifests[id] = { ggufFile: { rfilename: file, size: bytes.length, lfs: { sha256: SHA } } };
  hub.files[`/${repo}/resolve/main/${file}`] = bytes;
  return file;
}

const modelsRoot = () => join(home, "models");
const fileRequests = (file: string) => hub.requests.filter((r) => r.path.endsWith(file)).length;

function make(locals = [{ id: LOCAL_A }, { id: LOCAL_B, chatTemplate: "/t/b.jinja" }]): Runner {
  const clock = virtualClock();
  const store = createModelStore({
    root: modelsRoot(),
    hubUrl: hub.baseUrl,
    hash: async (path) => {
      steps.push("hash");
      return path.includes(PINNED_LOCAL.file) ? PINNED_LOCAL.sha256 : SHA;
    },
  });
  const server = createServer({
    home,
    deps: {
      spawn: (req) => {
        steps.push("spawn");
        return procs.spawn(req);
      },
      pidAlive: procs.pidAlive,
      kill: procs.kill,
      sleep: clock.sleep,
      now: clock.now,
    },
  });
  const runner = createRunner({
    home,
    observer: OBS,
    locals,
    deps: {
      store,
      server,
      ensureBinary: async (_home: string, deps: BinaryDeps) => {
        steps.push("binary");
        deps.onProgress?.({ received: 50, total: 100 });
        return "/opt/llama/llama-server";
      },
    },
  });
  runners.push(runner);
  return runner;
}

function record(runner: Runner): RunnerState[] {
  const states: RunnerState[] = [runner.state()];
  runner.subscribe((s) => states.push(s));
  return states;
}

const isReady = (r: Runner) => r.state().phase === "ready";
const presetText = () => readFileSync(serverPaths(home).preset, "utf8");

beforeEach(() => {
  hub = fakeHub();
  procs = fakeLlamaProcesses();
  home = mkdtempSync(join(tmpdir(), "rig-runner-"));
  steps = [];
  for (const id of [OBS, LOCAL_A, LOCAL_B]) publish(id);
  hub.manifests[DEFAULT_LOCAL_MODEL] = {
    ggufFile: { rfilename: PINNED_LOCAL.file, size: bytes.length, lfs: { sha256: SHA } },
  };
  hub.files[`/unsloth/Qwen3.6-35B-A3B-GGUF/resolve/main/${PINNED_LOCAL.file}`] = bytes;
});
afterEach(async () => {
  for (const r of runners.splice(0)) await r.stop();
  procs.stopAll();
  hub.stop();
  rmSync(home, { recursive: true, force: true });
});

describe("startup", () => {
  test("binary, then the observer model, then the server; progress reaches state()", async () => {
    const runner = make();
    const states = record(runner);
    await waitFor(() => isReady(runner));
    expect(steps.filter((s) => s !== "hash")).toEqual(["binary", "spawn"]);
    expect(steps.indexOf("hash")).toBeGreaterThan(steps.indexOf("binary"));
    expect(steps.indexOf("hash")).toBeLessThan(steps.indexOf("spawn"));

    expect(states).toContainEqual({ phase: "downloading", what: "llama-server", percent: 50 });
    const observer = states.filter(
      (s): s is Extract<RunnerState, { phase: "downloading" }> =>
        s.phase === "downloading" && s.what === "Observer",
    );
    expect(observer.length).toBeGreaterThan(0);
    expect(observer.at(-1)?.percent).toBe(100);
    const percents = observer.map((s) => s.percent);
    expect(percents).toEqual([...percents].sort((a, b) => a - b));
    expect(new Set(percents).size).toBe(percents.length);

    const starting = states.findIndex((s) => s.phase === "starting" && states.indexOf(s) > 0);
    expect(starting).toBeGreaterThan(states.indexOf(observer.at(-1) as RunnerState));
    const ready = runner.state();
    if (ready.phase !== "ready") throw new Error("not ready");
    expect(ready.key).toBe(procs.latest().request.env.LLAMA_API_KEY ?? "");
    expect(ready.baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  test("the preset lists the observer and the locals whose file name is known", async () => {
    const runner = make();
    await runner.ensureLocal(LOCAL_A).catch(() => {});
    await waitFor(() => isReady(runner));
    const ini = presetText();
    expect(ini).toContain(`[${runner.alias(OBS)}]`);
    expect(ini).toContain(`[${runner.alias(LOCAL_A)}]`);
    // No sidecar yet: its file name waits on the manifest.
    expect(ini).not.toContain(runner.alias(LOCAL_B));
  });

  test("a pinned local is in the preset before it is downloaded, at the store's path", async () => {
    const runner = make([{ id: DEFAULT_LOCAL_MODEL }, { id: LOCAL_B }]);
    await waitFor(() => isReady(runner));
    const path = join(modelsRoot(), PINNED_LOCAL.file);
    expect(existsSync(path)).toBe(false);
    expect(presetText()).toContain(
      `[${runner.alias(DEFAULT_LOCAL_MODEL)}]\nmodel = ${path}\nc = 65536\n`,
    );
    expect(presetText()).not.toContain(runner.alias(LOCAL_B));
  });

  test("a failed observer download ends stopped with the reason", async () => {
    delete hub.manifests[OBS];
    const runner = make();
    await waitFor(() => runner.state().phase === "stopped");
    const state = runner.state();
    expect(state.phase === "stopped" && state.reason).toMatch(/manifest for someone\/Observer/);
    expect(procs.spawned).toHaveLength(0);
  });

  test("a server that never comes up ends stopped with its last log line", async () => {
    procs.failNext = 3;
    procs.failLine = "error: cannot open preset";
    const runner = make();
    await waitFor(() => runner.state().phase === "stopped");
    expect(runner.state()).toEqual({ phase: "stopped", reason: "error: cannot open preset" });
  });
});

describe("client", () => {
  test("talks to the ready server with its key, by alias", async () => {
    const runner = make();
    await waitFor(() => isReady(runner));
    const fake = procs.latest().server;
    if (!fake) throw new Error("no fake server");
    fake.replies = ['{"ok":true}'];
    const reply = await runner
      .client()
      .chat({ model: runner.alias(OBS), system: "s", user: "u", format: {} });
    expect(reply).toBe('{"ok":true}');
    const sent = fake.requests.find((r) => r.path === "/v1/chat/completions");
    expect(sent?.model).toBe("someone~observer-gguf~q4_k_m");
    expect(sent?.auth).toBe(`Bearer ${procs.latest().request.env.LLAMA_API_KEY}`);
  });

  test("before the server is ready it rejects as offline", async () => {
    const runner = make();
    const error = await runner
      .client()
      .models()
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RunnerError);
    expect((error as RunnerError).kind).toBe("offline");
  });

  test("keeps working across a restart", async () => {
    const runner = make();
    await waitFor(() => isReady(runner));
    const client = runner.client();
    await runner.ensureLocal(LOCAL_A);
    await waitFor(() => isReady(runner));
    expect(procs.spawned).toHaveLength(2);
    const models = await client.models();
    expect(models).toEqual([]);
  });

  test("a restart that moved port shows in state() and the client follows it", async () => {
    const runner = make();
    await waitFor(() => isReady(runner));
    const before = runner.state();
    if (before.phase !== "ready") throw new Error("not ready");
    const client = runner.client();
    const first = procs.latest();
    const port = Number(new URL(before.baseUrl).port);
    procs.crash(first.pid);
    const other = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("other") });
    try {
      await waitFor(() => procs.spawned.length === 2 && isReady(runner));
      const after = runner.state();
      if (after.phase !== "ready") throw new Error("not ready");
      expect(after.key).toBe(before.key);
      expect(after.baseUrl).not.toBe(before.baseUrl);
      expect(after.baseUrl).toBe(procs.latest().server?.baseUrl ?? "-");
      expect(await client.models()).toEqual([]);
    } finally {
      other.stop(true);
    }
  });
});

describe("ensureLocal", () => {
  test("a pinned local downloads without a restart", async () => {
    const runner = make([{ id: DEFAULT_LOCAL_MODEL }]);
    await waitFor(() => isReady(runner));
    const preset = presetText();
    await runner.ensureLocal(DEFAULT_LOCAL_MODEL);
    expect(existsSync(join(modelsRoot(), PINNED_LOCAL.file))).toBe(true);
    await Bun.sleep(20);
    expect(procs.spawned).toHaveLength(1);
    expect(presetText()).toBe(preset);
    expect(isReady(runner)).toBe(true);
  });

  test("a non-default local's first download restarts the server on the same port and key", async () => {
    const runner = make();
    await waitFor(() => isReady(runner));
    const first = procs.latest();
    await runner.ensureLocal(LOCAL_B);
    await waitFor(() => isReady(runner));
    expect(procs.spawned).toHaveLength(2);
    const second = procs.latest();
    expect(second.request.env.LLAMA_API_KEY).toBe(first.request.env.LLAMA_API_KEY ?? "-");
    const port = (args: string[]) => args[args.indexOf("--port") + 1];
    expect(port(second.request.args)).toBe(port(first.request.args) ?? "-");
    const state = runner.state();
    expect(state.phase === "ready" && state.key).toBe(first.request.env.LLAMA_API_KEY ?? "-");
  });

  test("downloads a new local, then restarts the server with it in the preset", async () => {
    const runner = make();
    await waitFor(() => isReady(runner));
    const seen: DownloadProgress[] = [];
    await runner.ensureLocal(LOCAL_B, (p) => seen.push(p));
    expect(seen.at(-1)).toEqual({ received: bytes.length, total: bytes.length });
    expect(existsSync(join(modelsRoot(), "Coder-B-GGUF-Q8_0.gguf"))).toBe(true);
    await waitFor(() => isReady(runner));
    expect(procs.spawned).toHaveLength(2);
    expect(presetText()).toContain(
      `[${runner.alias(LOCAL_B)}]\nmodel = ${join(modelsRoot(), "Coder-B-GGUF-Q8_0.gguf")}\nc = 65536\nchat-template-file = /t/b.jinja\n`,
    );
  });

  test("a local already in the preset returns without a download or restart", async () => {
    const first = make();
    await first.ensureLocal(LOCAL_A);
    await first.stop();
    const runner = make();
    await waitFor(() => isReady(runner));
    const requests = hub.requests.length;
    const spawns = procs.spawned.length;
    await runner.ensureLocal(LOCAL_A);
    expect(hub.requests.length).toBe(requests);
    expect(procs.spawned).toHaveLength(spawns);
  });

  test("concurrent calls for one model share one download", async () => {
    const runner = make();
    await waitFor(() => isReady(runner));
    const a: DownloadProgress[] = [];
    const b: DownloadProgress[] = [];
    await Promise.all([
      runner.ensureLocal(LOCAL_B, (p) => a.push(p)),
      runner.ensureLocal(LOCAL_B, (p) => b.push(p)),
    ]);
    expect(fileRequests("Coder-B-GGUF-Q8_0.gguf")).toBe(1);
    expect(a.length).toBeGreaterThan(0);
    expect(b.length).toBeGreaterThan(0);
    await waitFor(() => isReady(runner));
    expect(procs.spawned).toHaveLength(2);
  });

  test("one caller cancelling leaves the shared download running for the other", async () => {
    const runner = make();
    await waitFor(() => isReady(runner));
    const first = new AbortController();
    const one = runner.ensureLocal(LOCAL_B, undefined, first.signal).catch((e: unknown) => e);
    const two = runner.ensureLocal(LOCAL_B);
    first.abort();
    expect(String(await one)).toMatch(/cancelled/);
    await two;
    expect(fileRequests("Coder-B-GGUF-Q8_0.gguf")).toBe(1);
  });

  test("when every caller cancels, the download stops and keeps its part file", async () => {
    const runner = make();
    await waitFor(() => isReady(runner));
    hub.stallAfter = 1_000;
    const c1 = new AbortController();
    const c2 = new AbortController();
    const both = Promise.allSettled([
      runner.ensureLocal(LOCAL_B, undefined, c1.signal),
      runner.ensureLocal(LOCAL_B, undefined, c2.signal),
    ]);
    // The file appears before its first bytes do, and the resume below starts from those.
    const part = join(modelsRoot(), "Coder-B-GGUF-Q8_0.gguf.part");
    await waitFor(() => existsSync(part) && statSync(part).size === 1_000);
    c1.abort();
    c2.abort();
    for (const r of await both) {
      expect(r.status).toBe("rejected");
      expect(String((r as PromiseRejectedResult).reason)).toMatch(/cancelled/);
    }
    // A later call resumes rather than waiting on the cancelled one.
    await runner.ensureLocal(LOCAL_B);
    const ranges = hub.requests.filter((r) => r.path.endsWith("Coder-B-GGUF-Q8_0.gguf"));
    expect(ranges.at(-1)?.range).toBe("bytes=1000-");
  });

  test("a model that isn't configured is refused", async () => {
    const runner = make();
    await expect(runner.ensureLocal("someone/Other-GGUF:Q4_K_M")).rejects.toThrow(/local\.models/);
  });

  test("a download during startup joins the next preset without an extra restart", async () => {
    const runner = make();
    await runner.ensureLocal(LOCAL_B);
    await waitFor(() => isReady(runner));
    expect(presetText()).toContain(`[${runner.alias(LOCAL_B)}]`);
    expect(procs.spawned.length).toBeLessThanOrEqual(2);
  });
});

test("alias is the request model name", () => {
  expect(make().alias(LOCAL_B)).toBe("someone~coder-b-gguf~q8_0");
});

test("stop stops the server, removes the state file and reports stopped", async () => {
  const runner = make();
  await waitFor(() => isReady(runner));
  const pid = procs.latest().pid;
  await runner.stop();
  expect(procs.pidAlive(pid)).toBe(false);
  expect(existsSync(serverPaths(home).state)).toBe(false);
  expect(runner.state().phase).toBe("stopped");
});
