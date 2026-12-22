import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestRenderer } from "@opentui/core/testing";
import { boot } from "../../../src/app/boot.tsx";
import { RELOAD_EXIT } from "../../../src/app/supervisor.ts";
import {
  alias,
  DEFAULT_LOCAL_MODEL,
  DEFAULT_OBSERVER_MODEL,
} from "../../../src/runner/model-id.ts";
import { localEnv } from "../../../src/session/profile.ts";
import { onStop, start, stopRigs } from "../../support/boot.ts";
import { fakeFromFixture } from "../../support/fake-agent.ts";
import { FAKE_RUNNER_KEY, fakeRunner, READY } from "../../support/fake-runner.ts";

afterEach(stopRigs);

test("local tabs: the picker lists the configured models; a missing config dir says to run init-local", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  const fake = fakeFromFixture("normal-turn");
  const localFake = fakeFromFixture("local-profile");
  const launched: string[] = [];
  const setup = await createTestRenderer({ width: 120, height: 70, exitOnCtrlC: false });
  const rig = await boot({
    launch: fake.launch,
    launchLocal: (model) => {
      launched.push(model);
      return localFake.launch;
    },
    runner: fakeRunner(),
    platform: "darwin",
    cwd: "/repo",
    env: { RIG_HOME: home },
    renderer: setup.renderer,
    exit: () => {},
    installSignals: false,
  });
  onStop(() => rig.shutdown.run());
  const frameWhere = async (predicate: (f: string) => boolean) => {
    const deadline = Date.now() + 3000;
    for (;;) {
      await setup.renderOnce();
      const f = setup.captureCharFrame();
      if (predicate(f) || Date.now() > deadline) return f;
      await Bun.sleep(5);
    }
  };
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  await setup.mockInput.typeText("/local");
  setup.mockInput.pressEnter();
  await frameWhere((f) => f.includes("Qwen3.6-35B-A3B"));
  setup.mockInput.pressEnter();
  const failed = await frameWhere((f) => f.includes("rig init-local"));
  expect(failed).toContain("Local profile isn't set up. Run `rig init-local`, then press r.");
  expect(launched).toEqual([]);
  expect(localFake.launches).toBe(0);

  mkdirSync(join(home, "local-claude"));
  setup.mockInput.pressKey("r");
  await frameWhere(() => localFake.launches === 1);
  expect(localFake.launches).toBe(1);
  expect(launched).toEqual([DEFAULT_LOCAL_MODEL]);
});

/** Every file under `dir`, as text, for finding a secret that must not be there. */
function allText(dir: string): string {
  let out = "";
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) out += readFileSync(join(entry.parentPath, entry.name), "utf8");
  }
  return out;
}

test("a local tab starts once the runner is ready, and the server key reaches the child's env only", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  mkdirSync(join(home, "local-claude"));
  const runner = fakeRunner({ state: { phase: "starting" } });
  const localFake = fakeFromFixture("local-profile");
  const envs: Array<Record<string, string | undefined>> = [];
  const { rig, setup, frameWhere } = await start("normal-turn", home, {
    runner,
    launchLocal: (model, r) => {
      const state = r.state();
      if (state.phase !== "ready") throw new Error("launched before ready");
      envs.push(
        localEnv(
          {},
          { configDir: "/c", baseUrl: state.baseUrl, key: state.key, model: r.alias(model) },
        ),
      );
      return localFake.launch;
    },
  });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  const opening = rig.tabs.open({ local: { model: DEFAULT_LOCAL_MODEL } });
  await Bun.sleep(30);
  expect(localFake.launches).toBe(0);
  runner.set(READY);
  const id = await opening;
  expect(localFake.launches).toBe(1);
  expect(envs).toEqual([
    {
      ANTHROPIC_BASE_URL: READY.baseUrl,
      ANTHROPIC_AUTH_TOKEN: FAKE_RUNNER_KEY,
      ANTHROPIC_API_KEY: "",
      CLAUDE_CONFIG_DIR: "/c",
      ANTHROPIC_MODEL: alias(DEFAULT_LOCAL_MODEL),
    },
  ]);
  void rig.tabs.controller(id)?.prompt("say hi");
  await frameWhere((f) => f.includes("BLUEFIN"));
  await rig.tabs.flush();
  // Persisted tab logs, run records and the debug log all live under the home directory.
  expect(allText(home)).not.toContain(FAKE_RUNNER_KEY);
  expect(setup.captureCharFrame()).not.toContain(FAKE_RUNNER_KEY);
});

test("a model that isn't downloaded: the tab shows progress, holds the prompt, and sends it when ready", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  mkdirSync(join(home, "local-claude"));
  const runner = fakeRunner({ holdLocal: true });
  const localFake = fakeFromFixture("local-profile");
  const { rig, setup, frameWhere } = await start("normal-turn", home, {
    runner,
    launchLocal: () => localFake.launch,
  });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  const opening = rig.tabs.open({ local: { model: DEFAULT_LOCAL_MODEL } });
  await frameWhere(() => runner.ensures.length === 1);
  runner.ensures[0]?.progress(34, 100);
  const f = await frameWhere((x) => x.includes("downloading Qwen3.6-35B-A3B 34%"));
  expect(f).toContain("local downloading Qwen3.6-35B-A3B 34%");
  expect(f).not.toContain(FAKE_RUNNER_KEY);
  void rig.tabs.controller("tab-2")?.prompt("say hi");
  await Bun.sleep(30);
  expect(localFake.launches).toBe(0);
  expect(
    rig.tabs
      .log("tab-2")
      ?.all()
      .some((e) => e.type === "user_prompt"),
  ).toBe(false);
  runner.ensures[0]?.done();
  await opening;
  expect(localFake.launches).toBe(1);
  await frameWhere((x) => x.includes("BLUEFIN"));
  expect(
    rig.tabs
      .log("tab-2")
      ?.all()
      .some((e) => e.type === "user_prompt"),
  ).toBe(true);
  expect(setup.captureCharFrame()).not.toContain("downloading");
});

test("a failed download is a retryable failure naming the model; a closed tab aborts it", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  mkdirSync(join(home, "local-claude"));
  const runner = fakeRunner({ holdLocal: true });
  const localFake = fakeFromFixture("local-profile");
  const { rig, frameWhere } = await start("normal-turn", home, {
    runner,
    launchLocal: () => localFake.launch,
  });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  const first = rig.tabs.open({ local: { model: DEFAULT_LOCAL_MODEL } });
  await frameWhere(() => runner.ensures.length === 1);
  runner.ensures[0]?.fail("HTTP 503");
  await first;
  const f = await frameWhere((x) => x.includes("Couldn't get"));
  expect(f).toContain("Couldn't get Qwen3.6-35B-A3B: HTTP 503");
  void rig.tabs.open({ local: { model: DEFAULT_LOCAL_MODEL } });
  await frameWhere(() => runner.ensures.length === 2);
  await rig.tabs.close("tab-3");
  expect(runner.ensures[1]?.aborted).toBe(true);
  expect(localFake.launches).toBe(0);
});

test("a model that is already there waits only for the server, not for another download", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  mkdirSync(join(home, "local-claude"));
  // The observer's model is still downloading, so the server isn't up yet.
  const runner = fakeRunner({ state: { phase: "downloading", what: "Qwen3-Coder", percent: 12 } });
  const localFake = fakeFromFixture("local-profile");
  const { rig, frameWhere } = await start("normal-turn", home, {
    runner,
    launchLocal: () => localFake.launch,
  });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  const opening = rig.tabs.open({ local: { model: DEFAULT_LOCAL_MODEL } });
  const f = await frameWhere((x) => x.includes("waiting for the model server"));
  expect(f).toContain("local waiting for the model server");
  expect(localFake.launches).toBe(0);
  runner.set(READY);
  await opening;
  expect(localFake.launches).toBe(1);
});

test("the picker reads the model store: display names at once, sizes and downloaded state as they arrive", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  mkdirSync(join(home, "local-claude"));
  let arrive: (s: { downloaded: boolean; size: number }) => void = () => {};
  const slow = new Promise<{ downloaded: boolean; size: number }>((resolve) => {
    arrive = resolve;
  });
  const runner = fakeRunner({ statuses: { [DEFAULT_LOCAL_MODEL]: slow } });
  const { rig, setup, frameWhere } = await start("normal-turn", home, {
    runner,
    launchLocal: () => fakeFromFixture("local-profile").launch,
  });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  await setup.mockInput.typeText("/local");
  setup.mockInput.pressEnter();
  const early = await frameWhere((x) => x.includes("Qwen3.6-35B-A3B"));
  expect(early).toContain("Qwen3.6-35B-A3B");
  expect(early).not.toContain("GB");
  arrive({ downloaded: true, size: 22.1e9 });
  const late = await frameWhere((x) => x.includes("22.1 GB"));
  expect(late).toContain("22.1 GB · downloaded");
});

test("a stopped runner turns a local tab's start into a retryable failure naming why", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  mkdirSync(join(home, "local-claude"));
  const runner = fakeRunner({ state: { phase: "stopped", reason: "port in use" } });
  const localFake = fakeFromFixture("local-profile");
  const { rig, frameWhere } = await start("normal-turn", home, {
    runner,
    launchLocal: () => localFake.launch,
  });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  await rig.tabs.open({ local: { model: DEFAULT_LOCAL_MODEL } });
  const f = await frameWhere((x) => x.includes("model server stopped"));
  expect(f).toContain("The local model server stopped: port in use");
  expect(localFake.launches).toBe(0);
});

test("the observer reads the tab and its overview reaches the panel", async () => {
  const { setup, rig, frameWhere, runner } = await start();
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  await setup.mockInput.typeText("say hi");
  setup.mockInput.pressEnter();
  const f = await frameWhere((frame) => frame.includes("answering a short"), 9000);
  expect(runner.chats[0]?.model).toBe(alias(DEFAULT_OBSERVER_MODEL));
  expect(f).toContain("answering a short");
  expect(f).toContain("Qwen3-4B-Instruct-2507");
}, 12_000);

test("the runner's state reaches the observer band, and Rig never says offline", async () => {
  const runner = fakeRunner({ state: { phase: "downloading", what: "Tiny", percent: 34 } });
  const { frameWhere } = await start("normal-turn", undefined, { runner });
  const f = await frameWhere((frame) => frame.includes("downloading"));
  expect(f).toContain("downloading Tiny 34%");
  runner.set({ phase: "starting" });
  expect(await frameWhere((frame) => frame.includes("starting"))).not.toContain("offline");
  runner.set({ phase: "stopped", reason: "port in use" });
  expect(await frameWhere((frame) => frame.includes("stopped: port"))).toContain(
    "stopped: port in use",
  );
});

test("the server key never reaches the screen or the saved run log", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  const { setup, rig, frameWhere } = await start("normal-turn", home);
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  const sessionId = rig.tabs.controllers()[0]?.sessionId ?? "";
  await setup.mockInput.typeText("say hi");
  setup.mockInput.pressEnter();
  const f = await frameWhere((frame) => frame.includes("answering a short"), 9000);
  expect(f).not.toContain(FAKE_RUNNER_KEY);
  await rig.shutdown.run(0);
  const raw = readFileSync(join(home, "sessions", sessionId, "events.jsonl"), "utf8");
  expect(raw).toContain("observer_result");
  expect(raw).not.toContain(FAKE_RUNNER_KEY);
}, 12_000);

test("quitting stops the runner; /reload leaves it running", async () => {
  const quit = await start();
  await quit.frameWhere(() => quit.rig.tabs.controllers()[0]?.status === "ready");
  expect(quit.runner.stops).toBe(0);
  await quit.rig.shutdown.run(0);
  expect(quit.runner.stops).toBe(1);

  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  const reload = await start("normal-turn", home, { reloadFile: join(home, "reload") });
  await reload.frameWhere(() => reload.rig.tabs.controllers()[0]?.status === "ready");
  await reload.setup.mockInput.typeText("/reload");
  reload.setup.mockInput.pressEnter();
  await reload.rig.shutdown.done;
  expect(reload.exits).toEqual([RELOAD_EXIT]);
  expect(reload.runner.stops).toBe(0);
});

describe("win32: no local models and no observer", () => {
  /** A runner that records every use: on win32 boot must not touch it. */
  const spyRunner = () => {
    const inner = fakeRunner();
    const used: string[] = [];
    const runner = new Proxy(inner, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          used.push(String(key));
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });
    return { runner, used };
  };

  test("a config asking for local models and an observer: Rig starts, never uses the runner, and says so", async () => {
    const home = mkdtempSync(join(tmpdir(), "rig-home-"));
    mkdirSync(join(home, "local-claude"));
    writeFileSync(
      join(home, "config.toml"),
      '[observer]\nmodel = "acme/Obs-GGUF:Q4_K_M"\n[local]\nmodels = ["acme/Small-GGUF:Q4_K_M"]\n',
    );
    const { runner, used } = spyRunner();
    const launched: string[] = [];
    const { setup, rig, frameWhere } = await start("normal-turn", home, {
      platform: "win32",
      runner,
      launchLocal: (model) => {
        launched.push(model);
        throw new Error("launchLocal must not run on win32");
      },
    });
    await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
    // An empty section is folded to its band; a click opens it on its caption.
    const lines = (await frameWhere((f) => /│ +▸ observer /.test(f))).split("\n");
    const y = lines.findIndex((l) => /│ +▸ observer /.test(l));
    await setup.mockMouse.click((lines[y] ?? "").indexOf("▸ observer") + 2, y);
    /** The panel column's text, its rows joined, so a wrapped line reads whole. */
    const panelText = (f: string) =>
      f
        .split("\n")
        .map((l) => (l.split("│").at(-1) ?? "").trim())
        .filter(Boolean)
        .join(" ");
    const note = "The observer is only available on a Mac for now.";
    const panel = await frameWhere((f) => panelText(f).includes(note));
    expect(panelText(panel)).toContain(note);
    expect(panel).not.toContain("observer off");

    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    const picker = await frameWhere((f) =>
      f.includes("Local models are only available on a Mac for now."),
    );
    expect(picker).toContain("Local models are only available on a Mac for now.");
    expect(picker).not.toContain("Small");
    setup.mockInput.pressEnter();
    await setup.renderOnce();

    // A tab opened on a local model by any other route still never reaches the runner.
    await rig.tabs.open({ local: { model: "acme/Small-GGUF:Q4_K_M" } }).catch(() => {});
    await rig.shutdown.run(0);
    expect(used).toEqual([]);
    expect(launched).toEqual([]);
    expect(rig.tabs.controllers().length).toBeGreaterThan(0);
  });

  test("darwin keeps both: the observer reads the runner and the picker lists the models", async () => {
    const home = mkdtempSync(join(tmpdir(), "rig-home-"));
    writeFileSync(join(home, "config.toml"), '[local]\nmodels = ["acme/Small-GGUF:Q4_K_M"]\n');
    const { runner, used } = spyRunner();
    const { setup, rig, frameWhere } = await start("normal-turn", home, {
      platform: "darwin",
      runner,
      launchLocal: () => fakeFromFixture("local-profile").launch,
    });
    await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
    await setup.mockInput.typeText("/local");
    setup.mockInput.pressEnter();
    const picker = await frameWhere((f) => f.includes("Small"));
    expect(picker).not.toContain("only available on a Mac");
    expect(used).toContain("subscribe");
    expect(used).toContain("modelStatus");
  });
});
