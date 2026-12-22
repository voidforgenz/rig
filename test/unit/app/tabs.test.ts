import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createRoot } from "solid-js";
import {
  AFTER_LOAD_PROBE_DELAY_MS,
  CONTEXT_PROBE_MS,
} from "../../../src/app/tabs/context-measure.ts";
import { createTabManager, LOCAL_YIELD_MS } from "../../../src/app/tabs/manager.ts";
import { createRigLogWriter, readRigLog } from "../../../src/persist/rig-log.ts";
import {
  createRunRecorder,
  listRuns,
  type RunRecord,
  type RunTab,
  readRuns,
} from "../../../src/persist/runs.ts";
import { createSideAdapter } from "../../../src/session/side-adapter.ts";
import { createUsageProbe } from "../../../src/session/usage-probe.ts";
import { createEventLog } from "../../../src/state/event-log.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { handoffPrompt } from "../../../src/state/handoff.ts";
import type { Limits } from "../../../src/state/usage.ts";
import { FAKE_SESSION, FakeAgent, type FakeScript, type Turn } from "../../support/fake-agent.ts";
import { fakeRunner } from "../../support/fake-runner.ts";

const agentText = (text: string, messageId = "m1") => ({
  kind: "update" as const,
  data: {
    sessionId: FAKE_SESSION,
    update: {
      sessionUpdate: "agent_message_chunk",
      messageId,
      content: { type: "text", text },
    },
  },
});

function setup(script: FakeScript = {}, root?: string) {
  const fake = new FakeAgent(script);
  let emptied = 0;
  const manager = createRoot(() =>
    createTabManager({
      launch: fake.launch,
      cwd: "/repo",
      onEmpty: () => void emptied++,
      onWaitingStart: () => {},
      schedule: (run) => run(),
      ...(root ? { persist: { root } } : {}),
    }),
  );
  return { fake, manager, emptied: () => emptied };
}

const settle = () => Bun.sleep(5);

test("Claude tabs get the plugin dirs; local tabs send none", async () => {
  const fake = new FakeAgent();
  const localFake = new FakeAgent();
  const manager = createRoot(() =>
    createTabManager({
      launch: fake.launch,
      cwd: "/repo",
      onEmpty: () => {},
      onWaitingStart: () => {},
      schedule: (run) => run(),
      systemAppend: () => "notes",
      pluginDirs: () => ["/bundle"],
      local: {
        launch: () => localFake.launch,
        preflight: () => undefined,
        models: ["coder"],
        limits: { firstOutputMs: 300_000, stallMs: 120_000, toolMs: 900_000 },
      },
    }),
  );
  await manager.open();
  await manager.open({ local: { model: "coder" } });
  expect((fake.newParams[0] as { _meta: unknown })._meta).toMatchObject({
    claudeCode: { options: { plugins: [{ type: "local", path: "/bundle" }] } },
  });
  const local = (localFake.newParams[0] as { _meta: { claudeCode: object } })._meta;
  expect(local.claudeCode).not.toHaveProperty("options");
});

test("a session that starts from a handoff text says so, until /clear", async () => {
  const fake = new FakeAgent();
  let heard: Array<{ handedOff?: boolean }> = [];
  const manager = createRoot(() =>
    createTabManager({
      launch: fake.launch,
      cwd: "/repo",
      onEmpty: () => {},
      onWaitingStart: () => {},
      schedule: (run) => run(),
      onSessions: (open) => {
        heard = open;
      },
    }),
  );
  const id = await manager.open();
  expect(heard).toMatchObject([{ local: false }]);
  expect(heard[0]?.handedOff).toBeUndefined();
  await manager.continueWith(id, "Starter");
  expect(heard).toMatchObject([{ handedOff: true }]);
  await manager.clear(id);
  expect(heard[0]?.handedOff).toBeUndefined();
});

test("every session a tab starts, /clear included, gets the extra system-prompt text", async () => {
  const fake = new FakeAgent();
  let notes = "first";
  const manager = createRoot(() =>
    createTabManager({
      launch: fake.launch,
      cwd: "/repo",
      onEmpty: () => {},
      onWaitingStart: () => {},
      schedule: (run) => run(),
      systemAppend: () => notes,
    }),
  );
  const id = await manager.open();
  notes = "second";
  await manager.clear(id);
  const appends = fake.newParams.map(
    (p) => (p as { _meta: { systemPrompt: { append: string } } })._meta.systemPrompt.append,
  );
  expect(appends).toHaveLength(2);
  expect(appends[0]).toEndWith("first");
  expect(appends[1]).toEndWith("second");
});

describe("observer per tab", () => {
  const reply = JSON.stringify({
    overview: "Answering.",
    assumptions: [],
    summaries: {},
    recap: "Answering a short question.",
    open_loops: [],
    routing_reason: "r",
    request_kind: "needs_judgement",
    mechanical_task: "",
  });

  test("each tab's activity reaches its own observer, whose result lands in that tab's log", async () => {
    const fake = new FakeAgent({ turns: [{ steps: [agentText("hello")] }] });
    const models: string[] = [];
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        observer: {
          model: "acme/Tiny-GGUF:Q4_K_M",
          runner: fakeRunner({
            reply: (r) => {
              models.push(r.model);
              return reply;
            },
          }),
          timers: { set: (run) => setTimeout(run, 1), clear: (h) => clearTimeout(h as number) },
        },
      }),
    );
    const id = await manager.open();
    await manager.controller(id)?.prompt("hi");
    await Bun.sleep(20);
    expect(models).toEqual(["acme~tiny-gguf~q4_k_m"]);
    expect(
      manager
        .log(id)
        ?.all()
        .filter((e) => e.type === "observer_result"),
    ).toHaveLength(1);
    await manager.close(id);
  });

  test("with open loops off the observer still runs but records none", async () => {
    const fake = new FakeAgent({ turns: [{ steps: [agentText("hello")] }] });
    const loopy = JSON.stringify({ ...JSON.parse(reply), open_loops: ["Decide the TTL"] });
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        observer: {
          model: "acme/Tiny-GGUF:Q4_K_M",
          openLoops: false,
          runner: fakeRunner({ reply: () => loopy }),
          timers: { set: (run) => setTimeout(run, 1), clear: (h) => clearTimeout(h as number) },
        },
      }),
    );
    const id = await manager.open();
    await manager.controller(id)?.prompt("hi");
    await Bun.sleep(20);
    const results = manager
      .log(id)
      ?.all()
      .flatMap((e) => (e.type === "observer_result" ? [e] : []));
    expect(results).toHaveLength(1);
    expect(results?.[0]?.openLoops).toEqual([]);
    expect(results?.[0]?.recap).toBe("Answering a short question.");
    await manager.close(id);
  });
});

const toolCall = {
  kind: "update" as const,
  data: {
    sessionId: FAKE_SESSION,
    update: {
      sessionUpdate: "tool_call",
      toolCallId: "toolu_1",
      title: "rm -rf dist",
      kind: "execute",
      status: "pending",
    },
  },
};
const askPermission = {
  kind: "permission" as const,
  data: {
    sessionId: FAKE_SESSION,
    toolCall: { toolCallId: "toolu_1", title: "rm -rf dist" },
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject_once" },
    ],
  },
};

describe("account limits (side session)", () => {
  const LIMITS = { week: { percent: 39 }, models: [], available: true };

  function limitsSetup(answer: () => Limits | undefined = () => LIMITS) {
    const fake = new FakeAgent({
      turns: [{ steps: [agentText("one")] }, { steps: [agentText("two")] }],
    });
    let clock = 1_000_000;
    let checks = 0;
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        now: () => clock,
        usage: {
          check: async () => {
            checks++;
            return answer();
          },
        },
        local: {
          launch: () => new FakeAgent().launch,
          preflight: () => undefined,
          models: ["coder"],
          limits: { firstOutputMs: 300_000, stallMs: 120_000, toolMs: 900_000 },
        },
      }),
    );
    return {
      fake,
      manager,
      checks: () => checks,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }

  test("the first Claude tab's ready asks; a visible turn_end asks again only after 60 s", async () => {
    const s = limitsSetup();
    const id = await s.manager.open();
    await settle();
    expect(s.checks()).toBe(1);
    expect(s.manager.limits()).toEqual(LIMITS);
    await s.manager.controller(id)?.prompt("hi");
    await settle();
    expect(s.checks()).toBe(1);
    s.advance(60_000);
    await s.manager.controller(id)?.prompt("again");
    await settle();
    expect(s.checks()).toBe(2);
  });

  test("a hidden draft turn doesn't ask", async () => {
    const s = limitsSetup();
    const id = await s.manager.open();
    await settle();
    s.advance(60_000);
    await s.manager.handoffDraft(id);
    await settle();
    expect(s.checks()).toBe(1);
  });

  test("an answer without limits stops the asking for this run", async () => {
    const s = limitsSetup(() => ({ models: [], available: false }));
    const id = await s.manager.open();
    await settle();
    s.advance(120_000);
    await s.manager.controller(id)?.prompt("hi");
    await settle();
    expect(s.checks()).toBe(1);
    expect(s.manager.limits()).toEqual({ models: [], available: false });
  });

  test("an empty answer after good limits keeps them and keeps asking", async () => {
    let n = 0;
    const s = limitsSetup(() => (n++ === 0 ? LIMITS : { models: [], available: false }));
    const id = await s.manager.open();
    await settle();
    s.advance(60_000);
    await s.manager.controller(id)?.prompt("hi");
    await settle();
    expect(s.checks()).toBe(2);
    expect(s.manager.limits()).toEqual(LIMITS);
    s.advance(60_000);
    await s.manager.controller(id)?.prompt("again");
    await settle();
    expect(s.checks()).toBe(3);
    expect(s.manager.limits()).toEqual(LIMITS);
  });

  test("no Claude tab: never asks", async () => {
    const s = limitsSetup();
    await s.manager.open({ local: { model: "coder" } });
    await settle();
    s.manager.refreshLimits();
    expect(s.checks()).toBe(0);
  });

  test("a failed check leaves the last limits and keeps asking later", async () => {
    const s = limitsSetup(() => undefined);
    const id = await s.manager.open();
    await settle();
    expect(s.manager.limits()).toBeUndefined();
    s.advance(60_000);
    await s.manager.controller(id)?.prompt("hi");
    await settle();
    expect(s.checks()).toBe(2);
  });

  test("a rate_limit event in any tab updates the account-wide limits", async () => {
    const s = limitsSetup();
    await s.manager.open();
    const second = await s.manager.open();
    await settle();
    s.advance(1);
    s.manager.log(second)?.append({
      type: "rate_limit",
      sessionId: FAKE_SESSION,
      window: "five_hour",
      percent: 42,
      status: "allowed",
    });
    expect(s.manager.limits()?.fiveHour).toEqual({ percent: 42 });
    expect(s.manager.limits()?.week).toEqual({ percent: 39 });
  });

  test("nothing from the side session reaches a tab's log or the tab's adapter", async () => {
    const tabFake = new FakeAgent();
    const probeFake = new FakeAgent({
      turns: [
        {
          steps: [agentText("## Usage\n\n### Limits\n\n**Weekly · all models** — **39%**\n", "u1")],
        },
      ],
    });
    const side = createSideAdapter({
      launch: probeFake.launch,
      cwd: join(mkdtempSync(join(tmpdir(), "rig-probe-")), "usage-probe"),
    });
    const probe = createUsageProbe({ side });
    const manager = createRoot(() =>
      createTabManager({
        launch: tabFake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        usage: probe,
      }),
    );
    const id = await manager.open();
    await Bun.sleep(30);
    expect(manager.limits()?.week).toEqual({ percent: 39 });
    expect(probeFake.prompts).toHaveLength(1);
    expect(tabFake.prompts).toHaveLength(0);
    const log = manager.log(id)?.all() ?? [];
    expect(log.some((e) => e.type === "user_prompt" || e.type === "message_chunk")).toBe(false);
    expect(manager.model.tabs().tabs).toHaveLength(1);
    await probe.close();
    await side.close();
  });
});

describe("local profile", () => {
  const limits = { firstOutputMs: 300_000, stallMs: 120_000, toolMs: 900_000 };

  function localSetup(script: FakeScript = {}, defaultScript: FakeScript = {}) {
    const fake = new FakeAgent(defaultScript);
    const localFake = new FakeAgent(script);
    const launched: string[] = [];
    const timers: Array<{ run: () => void; ms: number }> = [];
    let problem: string | undefined;
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        local: {
          launch: (model) => {
            launched.push(model);
            return localFake.launch;
          },
          preflight: () => problem,
          models: ["coder", "other"],
          limits,
          timers: {
            set: (run, ms) => {
              const t = { run, ms };
              timers.push(t);
              return t;
            },
            clear: (t) => {
              const i = timers.indexOf(t as (typeof timers)[number]);
              if (i !== -1) timers.splice(i, 1);
            },
          },
        },
      }),
    );
    return {
      fake,
      localFake,
      launched,
      timers,
      manager,
      setProblem: (p: string | undefined) => {
        problem = p;
      },
    };
  }

  const tab = (s: ReturnType<typeof localSetup>, id: string) =>
    s.manager.model.tabs().tabs.find((t) => t.id === id);

  test("opens on the local launcher with the chosen model; the default one stays idle", async () => {
    const s = localSetup();
    const id = await s.manager.open({ local: { model: "coder" } });
    expect(s.launched).toEqual(["coder"]);
    expect(s.fake.launches).toBe(0);
    expect(tab(s, id)).toMatchObject({ profile: "local", model: "coder", title: "coder" });
  });

  test("a default tab uses the normal launcher and starts no watchdog", async () => {
    const s = localSetup();
    const id = await s.manager.open();
    void s.manager.controller(id)?.prompt("hi");
    await settle();
    expect(tab(s, id)?.profile).toBe("default");
    expect(s.launched).toEqual([]);
    expect(s.timers).toEqual([]);
  });

  test("the panel gets the preset's context size, not the adapter's", async () => {
    const s = localSetup();
    await s.manager.open({ local: { model: "coder" } });
    await settle();
    expect(s.manager.model.active()?.view.context()).toMatchObject({ size: 65_536, local: true });
  });

  test("tab titles use display names over the configured ids; the id stays the model", async () => {
    const manager = createRoot(() =>
      createTabManager({
        launch: new FakeAgent().launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        local: {
          launch: () => new FakeAgent().launch,
          preflight: () => undefined,
          models: ["unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M", "acme/Tiny-GGUF:Q4_K_M"],
          limits,
        },
      }),
    );
    const id = await manager.open({ local: { model: "unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M" } });
    expect(manager.model.tabs().tabs.find((t) => t.id === id)).toMatchObject({
      title: "Qwen3.6-35B-A3B",
      model: "unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M",
    });
    expect(manager.model.modelName("acme/Tiny-GGUF:Q4_K_M")).toBe("Tiny");
    await manager.switchLocalModel(id, "acme/Tiny-GGUF:Q4_K_M");
    expect(manager.model.tabs().tabs.find((t) => t.id === id)?.title).toBe("Tiny");
  });

  test("a hang shows the failure with the limit in seconds, and r resends the prompt", async () => {
    const s = localSetup({ turns: [{ steps: [{ kind: "pause" }] }, { steps: [] }] });
    const id = await s.manager.open({ local: { model: "coder" } });
    void s.manager.controller(id)?.prompt("do it");
    await settle();
    expect(s.timers.map((t) => t.ms)).toEqual([300_000]);
    s.timers[0]?.run();
    await settle();
    const failures = s.manager
      .log(id)
      ?.all()
      .filter((e) => e.type === "failure");
    expect(failures).toMatchObject([
      {
        kind: "local_no_progress",
        message: "Local model stopped responding after 300s. Alt+M switches model.",
        recovery: "retry",
      },
    ]);
    await s.manager.controller(id)?.relaunch();
    await settle();
    expect(s.localFake.prompts).toHaveLength(2);
  });

  test("/clear stays local, on the same model", async () => {
    const s = localSetup();
    const id = await s.manager.open({ local: { model: "coder" } });
    await s.manager.clear(id);
    expect(s.launched).toEqual(["coder", "coder"]);
    expect(s.fake.launches).toBe(0);
    expect(tab(s, id)).toMatchObject({ profile: "local", model: "coder" });
  });

  test("handoff stays local", async () => {
    const s = localSetup();
    const id = await s.manager.open({ local: { model: "coder" } });
    await s.manager.continueWith(id, "Starter");
    expect(s.launched).toEqual(["coder", "coder"]);
    expect(s.fake.prompts).toHaveLength(0);
    expect(s.localFake.prompts).toHaveLength(1);
  });

  test("resume from a local tab opens a local tab, on that tab's model", async () => {
    const s = localSetup();
    await s.manager.open({ local: { model: "coder" } });
    const id = await s.manager.resume("past");
    expect(s.localFake.loadParams).toMatchObject([{ sessionId: "past" }]);
    expect(s.fake.loadParams).toEqual([]);
    expect(tab(s, id)).toMatchObject({ profile: "local", model: "coder" });
  });

  test("resume from a default tab stays on the default profile", async () => {
    const s = localSetup();
    await s.manager.open();
    await s.manager.resume("past");
    expect(s.fake.loadParams).toMatchObject([{ sessionId: "past" }]);
    expect(s.launched).toEqual([]);
  });

  test("the adapter's 'Not logged in' is no failure on a local tab", async () => {
    const s = localSetup({
      newSession: {
        steps: [
          {
            kind: "notify",
            method: "_auth/status_update",
            params: { authStatus: { kind: "none", label: "Not logged in" } },
          },
        ],
      },
    });
    const id = await s.manager.open({ local: { model: "coder" } });
    await settle();
    expect(
      s.manager
        .log(id)
        ?.all()
        .filter((e) => e.type === "failure"),
    ).toEqual([]);
  });

  test("switching model before any prompt starts fresh: nothing to resume, no failure", async () => {
    const s = localSetup();
    const id = await s.manager.open({ local: { model: "coder" } });
    await s.manager.switchLocalModel(id, "other");
    expect(s.launched).toEqual(["coder", "other"]);
    expect(s.localFake.loadParams).toEqual([]);
    expect(s.manager.controller(id)?.status).toBe("ready");
    expect(
      s.manager
        .log(id)
        ?.all()
        .filter((e) => e.type === "failure"),
    ).toEqual([]);
  });

  test("switching model restarts on the new one and resumes the same session", async () => {
    const s = localSetup({ turns: [{ steps: [] }] });
    const id = await s.manager.open({ local: { model: "coder" } });
    await s.manager.controller(id)?.prompt("hi");
    await s.manager.switchLocalModel(id, "other");
    expect(s.launched).toEqual(["coder", "other"]);
    expect(s.localFake.loadParams).toMatchObject([{ sessionId: FAKE_SESSION }]);
    expect(tab(s, id)?.model).toBe("other");
    expect(tab(s, id)?.sessionId).toBe(FAKE_SESSION);
    expect(s.manager.model.active()?.view.info().sessionId).toBe(FAKE_SESSION);
  });

  test("a missing config dir shows the failure in the tab, with no adapter", async () => {
    const s = localSetup();
    s.setProblem("Local profile isn't set up. Run `rig init-local`, then press r.");
    const id = await s.manager.open({ local: { model: "coder" } });
    expect(s.localFake.launches).toBe(0);
    expect(s.manager.controller(id)?.status).toBe("failed");
  });

  test("close disposes the watchdog", async () => {
    const s = localSetup({ turns: [{ steps: [{ kind: "pause" }] }] });
    const id = await s.manager.open({ local: { model: "coder" } });
    void s.manager.controller(id)?.prompt("do it");
    await settle();
    expect(s.timers).toHaveLength(1);
    s.localFake.release();
    await s.manager.close(id);
    expect(s.timers).toEqual([]);
  });

  test("a running local turn pauses the observer in every tab", async () => {
    const fake = new FakeAgent();
    const localFake = new FakeAgent({ turns: [{ steps: [{ kind: "pause" }] }] });
    const quiet: Array<() => void> = [];
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        observer: {
          model: "acme/Tiny-GGUF:Q4_K_M",
          runner: fakeRunner({ reply: () => "{}" }),
          timers: {
            set: (run) => {
              quiet.push(run);
              return 0;
            },
            clear: () => {},
          },
        },
        local: {
          launch: () => localFake.launch,
          preflight: () => undefined,
          models: ["coder", "other"],
          limits,
          timers: { set: () => 0, clear: () => {} },
        },
      }),
    );
    const plain = await manager.open();
    void manager.controller(plain)?.prompt("default tab work");
    await settle();
    const local = await manager.open({ local: { model: "coder" } });
    void manager.controller(local)?.prompt("local work");
    await settle();
    for (const run of quiet.splice(0)) run();
    const status = (id: string) =>
      manager
        .log(id)
        ?.all()
        .flatMap((e) => (e.type === "observer_status" ? [e.status] : []));
    expect(status(plain)).toEqual(["paused"]);
    expect(status(local)).toEqual(["paused"]);
    localFake.release();
    await manager.close(local);
    await manager.close(plain);
  });
});

describe("observer yields to local work", () => {
  function yieldSetup(script: FakeScript = { turns: [{ steps: [agentText("done")] }] }) {
    const fake = new FakeAgent();
    const localFake = new FakeAgent(script);
    const quiet: Array<() => void> = [];
    let clock = 1_000;
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        now: () => clock,
        observer: {
          model: "acme/Tiny-GGUF:Q4_K_M",
          runner: fakeRunner({ reply: () => "{}" }),
          timers: {
            set: (run) => {
              quiet.push(run);
              return 0;
            },
            clear: () => {},
          },
        },
        local: {
          launch: () => localFake.launch,
          preflight: () => undefined,
          models: ["coder"],
          limits: { firstOutputMs: 300_000, stallMs: 120_000, toolMs: 900_000 },
          timers: { set: () => 0, clear: () => {} },
        },
      }),
    );
    const statuses = (id: string) =>
      manager
        .log(id)
        ?.all()
        .flatMap((e) => (e.type === "observer_status" ? [e.status] : [])) ?? [];
    const fire = () => {
      for (const run of quiet.splice(0)) run();
    };
    return {
      manager,
      statuses,
      fire,
      setClock: (t: number) => {
        clock = t;
      },
      localFake,
    };
  }

  test("paused for two minutes after a local turn ends, then the observer runs again", async () => {
    const s = yieldSetup();
    const local = await s.manager.open({ local: { model: "coder" } });
    await s.manager.controller(local)?.prompt("local work");
    await settle();
    expect(s.manager.model.tabs().tabs.find((t) => t.id === local)?.status).toBe("idle");
    const plain = await s.manager.open();
    void s.manager.controller(plain)?.prompt("default tab work");
    await settle();
    s.setClock(1_000 + 60_000);
    s.fire();
    expect(s.statuses(plain)).toEqual(["paused"]);
    s.setClock(1_000 + LOCAL_YIELD_MS - 1);
    s.fire();
    expect(s.statuses(plain)).toEqual(["paused"]);
    s.setClock(1_000 + LOCAL_YIELD_MS);
    s.fire();
    expect(s.statuses(plain)).toEqual(["paused", "online"]);
  });

  test("with no local turn at all, the observer is never paused", async () => {
    const s = yieldSetup();
    const plain = await s.manager.open();
    void s.manager.controller(plain)?.prompt("default tab work");
    await settle();
    s.fire();
    expect(s.statuses(plain)).not.toContain("paused");
  });

  test("a running local turn pauses it however long it has run", async () => {
    const s = yieldSetup({ turns: [{ steps: [{ kind: "pause" }] }] });
    const local = await s.manager.open({ local: { model: "coder" } });
    void s.manager.controller(local)?.prompt("long");
    await settle();
    const plain = await s.manager.open();
    void s.manager.controller(plain)?.prompt("default tab work");
    await settle();
    s.setClock(1_000 + 10 * LOCAL_YIELD_MS);
    s.fire();
    expect(s.statuses(plain)).toEqual(["paused"]);
    s.localFake.release();
  });
});

describe("tab manager: persistence", () => {
  const stagedPlan = () => ({
    kind: "update" as const,
    data: {
      sessionId: FAKE_SESSION,
      update: {
        sessionUpdate: "plan",
        entries: [
          { content: "design: a", status: "completed", priority: "medium" },
          { content: "testing: b", status: "completed", priority: "medium" },
          { content: "perf: c", status: "pending", priority: "medium" },
        ],
      },
    },
  });
  const stagedSetup = () =>
    setup(
      {
        turns: [{ steps: [stagedPlan()] }, { steps: [] }],
        newSession: { response: { sessionId: "next", configOptions: [] } },
      },
      mkdtempSync(join(tmpdir(), "rig-tabs-")),
    );

  test("after /clear the todo strip starts empty", async () => {
    const s = stagedSetup();
    const id = await s.manager.open({ resumeSessionId: FAKE_SESSION });
    await s.manager.controller(id)?.prompt("plan it");
    await s.manager.clear(id);
    expect(s.manager.model.active()?.view.tasks().carried).toEqual([]);
  });

  test("a handoff carries the stages the old strip showed done", async () => {
    const s = stagedSetup();
    const id = await s.manager.open({ resumeSessionId: FAKE_SESSION });
    await s.manager.controller(id)?.prompt("plan it");
    await s.manager.continueWith(id, "Starter");
    expect(s.manager.model.active()?.view.tasks().carried).toEqual(["design", "testing"]);
  });

  test("a second handoff keeps the stages the first one carried", async () => {
    const s = setup({
      turns: [{ steps: [stagedPlan()] }, { steps: [] }, { steps: [] }],
      newSession: { response: { sessionId: "next", configOptions: [] } },
    });
    const id = await s.manager.open({ resumeSessionId: FAKE_SESSION });
    await s.manager.controller(id)?.prompt("plan it");
    await s.manager.continueWith(id, "First");
    await s.manager.continueWith(id, "Second");
    expect(s.manager.model.active()?.view.tasks().carried).toEqual(["design", "testing"]);
  });

  test("/clear after a handoff drops what the handoff carried", async () => {
    const s = setup({
      turns: [{ steps: [stagedPlan()] }, { steps: [] }],
      newSession: { response: { sessionId: "next", configOptions: [] } },
    });
    const id = await s.manager.open({ resumeSessionId: FAKE_SESSION });
    await s.manager.controller(id)?.prompt("plan it");
    await s.manager.continueWith(id, "First");
    await s.manager.clear(id);
    expect(s.manager.model.active()?.view.tasks().carried).toEqual([]);
  });

  test("round trip: a permission answered live comes back on resume, on its tool row", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-tabs-"));
    const live = setup({ turns: [{ steps: [toolCall, askPermission] }] }, root);
    const id = await live.manager.open();
    const log = live.manager.log(id);
    log?.subscribe((batch) => {
      if (batch.some((e) => e.type === "permission_request")) {
        queueMicrotask(() => live.manager.controller(id)?.respondPermission("toolu_1", "reject"));
      }
    });
    await live.manager.controller(id)?.prompt("clean up");
    await live.manager.close(id);
    expect(readRigLog(root, FAKE_SESSION).records.map((r) => r.type)).toEqual([
      "permission_request",
      "permission_outcome",
    ]);

    const resumed = setup({ loadSession: { replay: [toolCall] } }, root);
    const tab = await resumed.manager.open({ resumeSessionId: FAKE_SESSION });
    expect(resumed.manager.model.active()?.id).toBe(tab);
    const view = resumed.manager.model.active()?.view;
    expect(view?.transcript().items.map((i) => i.key)).toEqual([
      "tool:toolu_1",
      "permission:toolu_1",
    ]);
    expect(view?.transcript().items[1]).toMatchObject({
      outcome: { label: "Reject", allowed: false },
    });
    expect(view?.waiting().requests).toEqual([]);
  });

  test("flush writes every open tab's pending events (the quit path)", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-tabs-"));
    const { manager } = setup({ turns: [{ steps: [toolCall, askPermission] }] }, root);
    const id = await manager.open();
    void manager.controller(id)?.prompt("clean up");
    await settle();
    await manager.flush();
    expect(readRigLog(root, FAKE_SESSION).records.map((r) => r.type)).toEqual([
      "permission_request",
    ]);
    await manager.close(id);
  });

  test("notices go into the new tab's transcript before the session starts", async () => {
    const { manager } = setup();
    await manager.open({ notices: ["config.toml line 2: bad"] });
    const items = manager.model.active()?.view.transcript().items ?? [];
    expect(items[0]).toMatchObject({ kind: "notice", message: "config.toml line 2: bad" });
  });

  test("without persistence nothing is read or written", async () => {
    const { manager } = setup({ loadSession: { replay: [toolCall] } });
    await manager.open({ resumeSessionId: FAKE_SESSION });
    expect(
      manager.model
        .active()
        ?.view.transcript()
        .items.map((i) => i.key),
    ).toEqual(["tool:toolu_1"]);
  });
});

describe("tab manager", () => {
  test("open starts a session in a new active tab", async () => {
    const { manager, fake } = setup();
    const id = await manager.open();
    expect(manager.model.active()?.id).toBe(id);
    expect(manager.controller(id)?.status).toBe("ready");
    expect(fake.newParams).toHaveLength(1);
  });

  test("open with a session id resumes it", async () => {
    const { manager, fake } = setup();
    await manager.open({ resumeSessionId: "old" });
    expect(fake.loadParams).toMatchObject([{ sessionId: "old", cwd: "/repo", mcpServers: [] }]);
  });

  test("resume switches to a tab already showing that session", async () => {
    const { manager, fake } = setup();
    const first = await manager.open();
    await manager.open();
    await settle();
    expect(await manager.resume(FAKE_SESSION)).toBe(first);
    expect(manager.model.active()?.id).toBe(first);
    expect(fake.loadParams).toHaveLength(0);
  });

  test("close shuts the tab's adapter down; closing the last tab empties Rig", async () => {
    const { manager, fake, emptied } = setup();
    const a = await manager.open();
    const b = await manager.open();
    await manager.close(b);
    expect(fake.terminations).toBe(1);
    expect(manager.model.tabs().tabs.map((t) => t.id)).toEqual([a]);
    expect(emptied()).toBe(0);
    await manager.close(a);
    expect(emptied()).toBe(1);
    expect(manager.controllers()).toEqual([]);
  });

  test("clear gives the tab a fresh session and shuts the old adapter", async () => {
    const { manager, fake } = setup();
    const id = await manager.open();
    const before = manager.controller(id);
    await manager.clear(id);
    expect(manager.controller(id)).not.toBe(before);
    expect(before?.status).toBe("shut_down");
    expect(manager.controller(id)?.status).toBe("ready");
    expect(fake.newParams).toHaveLength(2);
    expect(manager.model.tabs().tabs).toHaveLength(1);
  });

  test("handoff draft: asks the session, returns that turn's agent text", async () => {
    const { manager, fake } = setup({
      turns: [{ steps: [agentText("Read src/a.ts. "), agentText("Next: fix it.")] }],
    });
    const id = await manager.open();
    const draft = await manager.handoffDraft(id);
    expect(draft).toBe("Read src/a.ts. Next: fix it.");
    const sent = fake.prompts[0] as { prompt: Array<{ text: string }> };
    expect(sent.prompt[0]?.text).toBe(handoffPrompt([]));
  });

  test("handoff draft keeps only the last agent message of the turn", async () => {
    const { manager } = setup({
      turns: [{ steps: [agentText("Looking…", "m1"), agentText("The prompt", "m2")] }],
    });
    const id = await manager.open();
    expect(await manager.handoffDraft(id)).toBe("The prompt");
  });

  test("continueWith replaces the session and sends the draft as its first message", async () => {
    const { manager, fake } = setup();
    const id = await manager.open();
    const old = manager.controller(id);
    await manager.continueWith(id, "Starter prompt");
    expect(old?.status).toBe("shut_down");
    const sent = fake.prompts.at(-1) as { prompt: Array<{ text: string }> };
    expect(sent.prompt[0]?.text).toBe("Starter prompt");
  });
});

describe("fresh start", () => {
  const planDone = {
    kind: "update" as const,
    data: {
      sessionId: FAKE_SESSION,
      update: {
        sessionUpdate: "plan",
        entries: [{ content: "Build it", status: "completed", priority: "medium" }],
      },
    },
  };
  const phases = (manager: ReturnType<typeof setup>["manager"], id: string) =>
    manager
      .log(id)
      ?.all()
      .flatMap((e) => (e.type === "fresh_start" ? [[e.phase, e.draft]] : [])) ?? [];
  const promptText = (fake: FakeAgent, i: number) =>
    (fake.prompts[i] as { prompt: Array<{ text: string }> }).prompt[0]?.text;

  test("a finished task list is offered, drafted with the open loops, then shown drafted", async () => {
    const { manager, fake } = setup({
      turns: [
        { steps: [planDone, agentText("Done.")] },
        { steps: [agentText("Continue X", "m9")] },
      ],
    });
    const id = await manager.open();
    manager.log(id)?.append({
      type: "observer_result",
      sessionId: FAKE_SESSION,
      model: "m",
      overview: "",
      assumptions: [],
      summaries: {},
      openLoops: ["Decide the TTL"],
    });
    await manager.controller(id)?.prompt("go");
    await settle();
    expect(promptText(fake, 1)).toBe(handoffPrompt(["Decide the TTL"]));
    expect(phases(manager, id)).toEqual([
      ["offered", undefined],
      ["drafted", "Continue X"],
    ]);
    expect(fake.prompts).toHaveLength(2);
  });

  test("no task list, no offer", async () => {
    const { manager, fake } = setup({ turns: [{ steps: [agentText("Done.")] }] });
    const id = await manager.open();
    await manager.controller(id)?.prompt("go");
    await settle();
    expect(phases(manager, id)).toEqual([]);
    expect(fake.prompts).toHaveLength(1);
  });

  test("cancelDraft while drafting cancels the turn and closes; the next prompt shows no draft", async () => {
    const { manager, fake } = setup({
      turns: [
        { steps: [planDone] },
        { steps: [agentText("Half a dra", "m9"), { kind: "pause" }] },
        { steps: [agentText("Sure.", "m10")] },
      ],
    });
    const id = await manager.open();
    await manager.controller(id)?.prompt("go");
    await settle();
    expect(phases(manager, id)).toEqual([["offered", undefined]]);
    await manager.cancelDraft(id);
    expect(fake.cancels).toHaveLength(1);
    expect(phases(manager, id)).toEqual([
      ["offered", undefined],
      ["closed", undefined],
    ]);
    await manager.controller(id)?.prompt("next");
    const texts = JSON.stringify(manager.model.active()?.view.transcript().items);
    expect(texts).not.toContain("Half a dra");
    expect(texts).toContain("next");
    expect(texts).toContain("Sure.");
  });

  test("cancelDraft on a finished draft closes it; with no offer it does nothing", async () => {
    const { manager, fake } = setup({
      turns: [{ steps: [planDone] }, { steps: [agentText("Continue X", "m9")] }],
    });
    const id = await manager.open();
    await manager.cancelDraft(id);
    expect(phases(manager, id)).toEqual([]);
    await manager.controller(id)?.prompt("go");
    await settle();
    await manager.cancelDraft(id);
    expect(phases(manager, id).at(-1)).toEqual(["closed", undefined]);
    expect(fake.cancels).toHaveLength(0);
  });

  test("closeFreshStart closes the offer", async () => {
    const { manager } = setup({
      turns: [{ steps: [planDone] }, { steps: [agentText("Continue X", "m9")] }],
    });
    const id = await manager.open();
    await manager.controller(id)?.prompt("go");
    await settle();
    manager.closeFreshStart(id);
    expect(phases(manager, id).at(-1)).toEqual(["closed", undefined]);
  });

  const notices = (manager: ReturnType<typeof setup>["manager"], id: string) =>
    manager
      .log(id)
      ?.all()
      .flatMap((e) => (e.type === "notice" ? [e.message] : [])) ?? [];
  const NO_DRAFT = "Couldn't write a starter prompt; /handoff to try again";

  test("a prompt already sent when the list finishes is answered before any offer", async () => {
    const { manager, fake } = setup({
      turns: [
        { steps: [planDone] },
        { steps: [{ kind: "pause" }, agentText("Sure.", "m2")] },
        { steps: [agentText("Continue X", "m9")] },
      ],
    });
    const id = await manager.open();
    const c = manager.controller(id);
    void c?.prompt("go");
    void c?.prompt("next");
    await settle();
    // Turn 1 ended with the list done, but "next" is still running: no hidden turn yet.
    expect(fake.prompts).toHaveLength(2);
    expect(phases(manager, id)).toEqual([]);
    fake.release();
    await settle();
    expect(fake.prompts).toHaveLength(3);
    expect(promptText(fake, 2)).toBe(handoffPrompt([]));
    expect(phases(manager, id)).toEqual([
      ["offered", undefined],
      ["drafted", "Continue X"],
    ]);
    const texts = JSON.stringify(manager.model.active()?.view.transcript().items);
    expect(texts).toContain("next");
    expect(texts).toContain("Sure.");
    expect(texts).not.toContain("Continue X");
  });

  for (const [name, turn] of [
    ["cancelled", { steps: [agentText("Half a dra", "m9")], result: { stopReason: "cancelled" } }],
    [
      "max_tokens",
      { steps: [agentText("Half a dra", "m9")], result: { stopReason: "max_tokens" } },
    ],
    ["a failure", { steps: [agentText("Half a dra", "m9")], error: RequestError.internalError() }],
  ] as Array<[string, Turn]>) {
    test(`a draft turn ending with ${name} is no draft: closed, with a notice`, async () => {
      const { manager } = setup({ turns: [{ steps: [planDone] }, turn] });
      const id = await manager.open();
      await manager.controller(id)?.prompt("go");
      await settle();
      expect(phases(manager, id)).toEqual([
        ["offered", undefined],
        ["closed", undefined],
      ]);
      expect(notices(manager, id)).toEqual([NO_DRAFT]);
    });
  }

  test("an empty draft closes the offer with the same notice", async () => {
    const { manager } = setup({ turns: [{ steps: [planDone] }, { steps: [] }] });
    const id = await manager.open();
    await manager.controller(id)?.prompt("go");
    await settle();
    expect(phases(manager, id).at(-1)).toEqual(["closed", undefined]);
    expect(notices(manager, id)).toEqual([NO_DRAFT]);
  });

  test("clearing the tab while drafting drops the offer; its reply lands nowhere", async () => {
    const { manager } = setup({
      turns: [{ steps: [planDone] }, { steps: [agentText("Continue X", "m9"), { kind: "pause" }] }],
    });
    const id = await manager.open();
    await manager.controller(id)?.prompt("go");
    await settle();
    const oldLog = manager.log(id);
    await manager.clear(id);
    await settle();
    const landed = (oldLog?.all() ?? []).filter(
      (e) => (e.type === "fresh_start" && e.phase !== "offered") || e.type === "notice",
    );
    expect(landed).toEqual([]);
    expect(phases(manager, id)).toEqual([]);
  });

  test("offerFreshStart offers even without a finished list, once while open", async () => {
    const { manager, fake } = setup({ turns: [{ steps: [agentText("Continue Y", "m9")] }] });
    const id = await manager.open();
    manager.offerFreshStart(id);
    manager.offerFreshStart(id);
    await settle();
    expect(promptText(fake, 0)).toBe(handoffPrompt([]));
    expect(phases(manager, id)).toEqual([
      ["offered", undefined],
      ["drafted", "Continue Y"],
    ]);
  });
});

describe("run recording and restore", () => {
  function runSetup(local = false, script: FakeScript = {}, claudeModel?: string) {
    const fake = new FakeAgent({ turns: [{ steps: [agentText("ok")] }], ...script });
    const localFake = new FakeAgent({});
    const syncs: RunTab[][] = [];
    let clock = 100;
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        now: () => clock,
        runs: { id: "run-1", sync: (tabs) => void syncs.push(structuredClone(tabs)) },
        ...(claudeModel ? { claudeModel } : {}),
        ...(local
          ? {
              local: {
                launch: () => localFake.launch,
                preflight: () => undefined,
                models: ["coder", "other"],
                limits: { firstOutputMs: 300_000, stallMs: 120_000, toolMs: 900_000 },
              },
            }
          : {}),
      }),
    );
    return {
      fake,
      manager,
      syncs,
      last: () => syncs.at(-1),
      tick: (t: number) => {
        clock = t;
      },
    };
  }

  const runOf = (tabs: RunTab[]): RunRecord => ({
    v: 1,
    id: "old",
    cwd: "/repo",
    pid: 1,
    startedAt: 1,
    updatedAt: 1,
    tabs,
  });
  const rt = (sessionId: string, lastActiveAt: number, extra: Partial<RunTab> = {}): RunTab => ({
    sessionId,
    earlier: [],
    lastActiveAt,
    ...extra,
  });
  const sids = (s: ReturnType<typeof runSetup>) =>
    s.manager.model.tabs().tabs.map((t) => t.sessionId);

  test("a tab is recorded once its session has a prompt; the id comes from the options", async () => {
    const s = runSetup();
    expect(s.manager.runId()).toBe("run-1");
    const id = await s.manager.open();
    expect(s.syncs.every((tabs) => tabs.length === 0)).toBe(true);
    await s.manager.controller(id)?.prompt("hi");
    expect(s.last()).toEqual([{ sessionId: FAKE_SESSION, earlier: [], lastActiveAt: 100 }]);
  });

  test("opening Rig and quitting with no prompt writes no run", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-runs-"));
    const fake = new FakeAgent({});
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        runs: createRunRecorder({ root, cwd: "/repo", pid: 1 }),
      }),
    );
    const id = await manager.open();
    await manager.close(id);
    expect(readRuns(root)).toEqual([]);
  });

  test("a failed resume's fallback session with no prompt is not recorded", async () => {
    const fake = new FakeAgent({ loadSession: { error: RequestError.resourceNotFound("gone") } });
    const syncs: RunTab[][] = [];
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        runs: { id: "run-1", sync: (tabs) => void syncs.push(structuredClone(tabs)) },
      }),
    );
    const id = await manager.open({ resumeSessionId: "gone" });
    expect(manager.controller(id)?.sessionId).toBe(FAKE_SESSION);
    expect(syncs.every((tabs) => tabs.length === 0)).toBe(true);
  });

  test("a prompt in a tab moves the record's updatedAt", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-runs-"));
    const fake = new FakeAgent({});
    let clock = 100;
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        runs: createRunRecorder({ root, cwd: "/repo", pid: 1, now: () => clock }),
      }),
    );
    const id = await manager.open({ resumeSessionId: "s1" });
    expect(readRuns(root)[0]?.updatedAt).toBe(100);
    clock = 200;
    await manager.controller(id)?.prompt("hi");
    expect(readRuns(root)[0]?.updatedAt).toBe(200);
  });

  test("closing the last tab keeps it in the record", async () => {
    const s = runSetup();
    const id = await s.manager.open({ resumeSessionId: "s1" });
    await s.manager.close(id);
    expect(s.last()?.map((t) => t.sessionId)).toEqual(["s1"]);
  });

  test("restoring two tabs one after another keeps both open", async () => {
    const s = runSetup();
    await s.manager.open();
    await s.manager.restoreTab(rt("a", 1));
    await s.manager.restoreTab(rt("b", 2));
    expect(sids(s)).toEqual(["a", "b"]);
  });

  test("restoring two runs one after another keeps both", async () => {
    const s = runSetup();
    await s.manager.open();
    await s.manager.restoreRun(runOf([rt("a", 1)]));
    await s.manager.restoreRun(runOf([rt("b", 2)]));
    expect(sids(s)).toEqual(["a", "b"]);
  });

  test("restoreTab fills the untouched launch tab in place", async () => {
    const s = runSetup();
    const first = await s.manager.open();
    const id = await s.manager.restoreTab(rt("a", 1));
    expect(id).toBe(first);
    expect(sids(s)).toEqual(["a"]);
  });

  test("/clear with no prompt, then quit: no run is listed", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-runs-"));
    const fake = new FakeAgent({});
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        runs: createRunRecorder({ root, cwd: "/repo", pid: 1 }),
      }),
    );
    const id = await manager.open();
    await manager.clear(id);
    await manager.close(id);
    expect(
      listRuns(readRuns(root), { cwd: "/repo", currentRunId: "", alive: () => false }),
    ).toEqual([]);
  });

  test("a second /clear on an unprompted session adds nothing to earlier", async () => {
    const s = runSetup();
    const id = await s.manager.open({ resumeSessionId: "s1" });
    await s.manager.clear(id);
    await s.manager.clear(id);
    expect(s.last()?.[0]?.earlier).toEqual(["s1"]);
  });

  test("/clear then quit: the run is still listed, the old session in earlier", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-runs-"));
    const fake = new FakeAgent({});
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        runs: createRunRecorder({ root, cwd: "/repo", pid: 1 }),
      }),
    );
    const id = await manager.open({ resumeSessionId: "s1" });
    await manager.controller(id)?.prompt("hi");
    await manager.clear(id);
    await manager.close(id);
    const listed = listRuns(readRuns(root), { cwd: "/repo", currentRunId: "", alive: () => false });
    expect(listed.map((r) => r.tabs)).toEqual([
      [{ sessionId: FAKE_SESSION, earlier: ["s1"], lastActiveAt: expect.any(Number) }],
    ]);
  });

  test("restoreTab next to a cleared tab keeps that tab and its earlier sessions", async () => {
    const s = runSetup();
    const id = await s.manager.open({ resumeSessionId: "s1" });
    await s.manager.clear(id);
    await s.manager.restoreTab(rt("a", 1));
    expect(sids(s)).toEqual([FAKE_SESSION, "a"]);
    expect(s.last()?.map((t) => [t.sessionId, t.earlier])).toEqual([
      [FAKE_SESSION, ["s1"]],
      ["a", []],
    ]);
  });

  test("a cleared tab's entry whose session won't load falls back, keeping earlier", async () => {
    const fake = new FakeAgent({ loadSession: { error: RequestError.resourceNotFound("new") } });
    const syncs: RunTab[][] = [];
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        runs: { id: "run-1", sync: (tabs) => void syncs.push(structuredClone(tabs)) },
      }),
    );
    await manager.open();
    const id = await manager.restoreTab(rt("new", 1, { earlier: ["s1"] }));
    expect(manager.controller(id)?.status).toBe("ready");
    expect(
      manager
        .log(id)
        ?.all()
        .some((e) => e.type === "failure"),
    ).toBe(true);
    expect(syncs.at(-1)).toEqual([{ sessionId: FAKE_SESSION, earlier: ["s1"], lastActiveAt: 1 }]);
  });

  test("a handoff's carried stages go into the run record; /clear takes them out", async () => {
    const plan = {
      kind: "update" as const,
      data: {
        sessionId: FAKE_SESSION,
        update: {
          sessionUpdate: "plan",
          // An open todo, so the finished-list offer doesn't start a draft turn.
          entries: [
            { content: "design: a", status: "completed", priority: "medium" },
            { content: "tests: b", status: "pending", priority: "medium" },
          ],
        },
      },
    };
    const s = runSetup(false, {
      turns: [{ steps: [plan] }, { steps: [] }],
      newSession: { response: { sessionId: "next", configOptions: [] } },
    });
    const id = await s.manager.open({ resumeSessionId: FAKE_SESSION });
    await s.manager.controller(id)?.prompt("plan it");
    await s.manager.continueWith(id, "Starter");
    expect(s.last()?.[0]?.carried).toEqual(["design"]);
    await s.manager.clear(id);
    expect(s.last()?.[0]).not.toHaveProperty("carried");
  });

  test("restore shows the stages the tab had carried, and none when it had none", async () => {
    const s = runSetup();
    await s.manager.open();
    await s.manager.restoreTab(rt("a", 1, { earlier: ["s1"], carried: ["design", "testing"] }));
    expect(s.manager.model.active()?.view.tasks().carried).toEqual(["design", "testing"]);
    expect(s.last()?.[0]?.carried).toEqual(["design", "testing"]);
    await s.manager.restoreTab(rt("b", 2, { earlier: ["s2"] }));
    expect(s.manager.model.active()?.view.tasks().carried).toEqual([]);
  });

  test("clear and continueWith put the old session id into earlier", async () => {
    const s = runSetup();
    const id = await s.manager.open({ resumeSessionId: "s1" });
    await s.manager.clear(id);
    expect(s.last()?.[0]?.earlier).toEqual(["s1"]);
    expect(s.last()?.[0]?.sessionId).toBe(FAKE_SESSION);
    // The cleared session gets history, so continueWith keeps it too.
    await s.manager.controller(id)?.prompt("hi");
    await s.manager.continueWith(id, "go on");
    expect(s.last()?.[0]?.earlier).toEqual([FAKE_SESSION, "s1"]);
  });

  test("close drops the tab; selecting a tab stamps lastActiveAt", async () => {
    const s = runSetup();
    const a = await s.manager.open({ resumeSessionId: "s1" });
    s.tick(200);
    const b = await s.manager.open({ resumeSessionId: "s2" });
    expect(s.last()?.map((t) => [t.sessionId, t.lastActiveAt])).toEqual([
      ["s1", 100],
      ["s2", 200],
    ]);
    s.tick(300);
    s.manager.model.select(a);
    expect(s.last()?.map((t) => t.lastActiveAt)).toEqual([300, 200]);
    s.tick(400);
    s.manager.model.cycle(1);
    expect(s.last()?.map((t) => t.lastActiveAt)).toEqual([300, 400]);
    await s.manager.close(b);
    expect(s.last()?.map((t) => t.sessionId)).toEqual(["s1"]);
  });

  test("prompting in a tab stamps its lastActiveAt; a hidden draft prompt does not", async () => {
    const s = runSetup();
    const a = await s.manager.open({ resumeSessionId: "s1" });
    s.tick(200);
    await s.manager.open({ resumeSessionId: "s2" });
    s.tick(300);
    await s.manager.controller(a)?.prompt("still here");
    expect(s.last()?.map((t) => [t.sessionId, t.lastActiveAt])).toEqual([
      ["s1", 300],
      ["s2", 200],
    ]);
    s.tick(400);
    await s.manager.handoffDraft(a);
    expect(s.last()?.map((t) => t.lastActiveAt)).toEqual([300, 200]);
  });

  test("closing the active tab stamps the tab that becomes active", async () => {
    const s = runSetup();
    await s.manager.open({ resumeSessionId: "s1" });
    s.tick(200);
    const b = await s.manager.open({ resumeSessionId: "s2" });
    s.tick(300);
    await s.manager.close(b);
    expect(s.last()).toEqual([{ sessionId: "s1", earlier: [], lastActiveAt: 300 }]);
  });

  test("a local tab records its model, and switching models keeps the session", async () => {
    const s = runSetup(true);
    const id = await s.manager.open({ local: { model: "coder" }, resumeSessionId: "l1" });
    expect(s.last()?.[0]).toMatchObject({ sessionId: "l1", localModel: "coder", earlier: [] });
    await s.manager.switchLocalModel(id, "other");
    expect(s.last()?.[0]).toMatchObject({ sessionId: "l1", localModel: "other", earlier: [] });
  });

  const modelOption = (currentValue: string) => ({
    id: "model",
    name: "Model",
    type: "select",
    currentValue,
    options: [
      { value: "opus", name: "Opus 5.5" },
      { value: "fable", name: "Fable 5.1" },
    ],
  });

  test("a Claude tab records the model picked in it", async () => {
    const s = runSetup(false, {
      loadSession: { response: { configOptions: [modelOption("fable")] } },
    });
    const id = await s.manager.open({ resumeSessionId: "s1" });
    await s.manager.controller(id)?.setConfigOption("model", "opus");
    expect(s.last()?.[0]).toMatchObject({ sessionId: "s1", model: "opus" });
  });

  test("a restored tab goes back to its saved model, over the adapter's pin", async () => {
    const s = runSetup(false, {
      loadSession: { response: { configOptions: [modelOption("fable")] } },
    });
    await s.manager.restoreTab(rt("s2", 1, { model: "opus" }));
    expect(s.fake.configRequests).toEqual([{ sessionId: "s2", configId: "model", value: "opus" }]);
  });

  test("/clear keeps the model picked in the tab", async () => {
    const s = runSetup(
      false,
      {
        newSession: { response: { sessionId: FAKE_SESSION, configOptions: [modelOption("opus")] } },
      },
      "opus",
    );
    const id = await s.manager.open();
    await s.manager.controller(id)?.setConfigOption("model", "fable");
    await s.manager.clear(id);
    expect(s.fake.configRequests).toHaveLength(2);
    expect(s.fake.configRequests.at(-1)).toMatchObject({ configId: "model", value: "fable" });
  });

  test("restoreRun fills a pristine active tab with the first run tab and opens the rest", async () => {
    const s = runSetup();
    const first = await s.manager.open();
    await s.manager.restoreRun(runOf([rt("a", 10), rt("b", 30), rt("c", 20)]));
    expect(sids(s)).toEqual(["a", "b", "c"]);
    expect(s.manager.model.tabs().tabs[0]?.id).toBe(first);
    expect(s.manager.model.active()?.id).toBe(s.manager.model.tabOfSession("b"));
  });

  test("restoreRun adds every tab after a used active tab, keeping earlier lists", async () => {
    const s = runSetup();
    const first = await s.manager.open();
    await s.manager.controller(first)?.prompt("hi");
    await s.manager.restoreRun(runOf([rt("a", 10, { earlier: ["x"] }), rt("b", 20)]));
    expect(sids(s)).toEqual([FAKE_SESSION, "a", "b"]);
    expect(s.last()?.[1]?.earlier).toEqual(["x"]);
    expect(s.manager.model.active()?.id).toBe(s.manager.model.tabOfSession("b"));
  });

  test("a run tab whose session is already open selects that tab, no duplicate", async () => {
    const s = runSetup();
    await s.manager.open({ resumeSessionId: "a" });
    const z = await s.manager.open({ resumeSessionId: "z" });
    await s.manager.controller(z)?.prompt("hi");
    // "b" is the most recently active run tab, so the final select does not pick "a".
    s.tick(500);
    await s.manager.restoreRun(runOf([rt("a", 5), rt("b", 99)]));
    expect(sids(s)).toEqual(["a", "z", "b"]);
    // "a" was selected on the way (stamped with the clock), not re-opened or left alone.
    expect(s.last()?.map((t) => t.lastActiveAt)).toEqual([500, 100, 500]);
    expect(s.manager.model.active()?.id).toBe(s.manager.model.tabOfSession("b"));
    // Restoring only the already-open tab selects it.
    await s.manager.restoreRun(runOf([rt("a", 5)]));
    expect(sids(s)).toEqual(["a", "z", "b"]);
    expect(s.manager.model.active()?.id).toBe(s.manager.model.tabOfSession("a"));
  });

  test("a pristine active tab that already holds a run session is kept, not replaced", async () => {
    const s = runSetup();
    await s.manager.open({ resumeSessionId: "a" });
    await s.manager.restoreRun(runOf([rt("a", 1), rt("b", 2)]));
    expect(sids(s)).toEqual(["a", "b"]);
  });

  test("a tab whose session fails to load does not stop the others coming back", async () => {
    const good = new FakeAgent({});
    const bad = new FakeAgent({
      loadSession: { error: RequestError.resourceNotFound("gone") },
    });
    let launches = 0;
    const manager = createRoot(() =>
      createTabManager({
        launch: (...args) => {
          launches++;
          return (launches === 3 ? bad : good).launch(...args);
        },
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
      }),
    );
    await manager.open();
    await manager.restoreRun(runOf([rt("a", 1), rt("b", 2), rt("c", 3)]));
    const tabs = manager.model.tabs().tabs;
    expect(tabs.map((t) => t.sessionId)).toEqual(["a", FAKE_SESSION, "c"]);
    const failed = manager.log(tabs[1]?.id ?? "")?.all();
    expect(failed?.some((e) => e.type === "failure")).toBe(true);
  });

  test("a saved tab on a model that isn't configured reopens on the first one, with a notice", async () => {
    const s = runSetup(true);
    await s.manager.open();
    await s.manager.controller(s.manager.model.active()?.id ?? "")?.prompt("hi");
    const id = await s.manager.restoreTab(rt("l8", 1, { localModel: "qwen3-coder:latest" }));
    expect(s.manager.model.tabs().tabs.find((x) => x.id === id)).toMatchObject({
      profile: "local",
      model: "coder",
    });
    expect(s.last()?.at(-1)).toMatchObject({ sessionId: "l8", localModel: "coder" });
    const notices = s.manager
      .log(id)
      ?.all()
      .flatMap((e) => (e.type === "notice" ? [e.message] : []));
    expect(notices).toEqual([
      "This tab was on qwen3-coder:latest, which isn't in local.models. Reopened on coder.",
    ]);
  });

  test("a saved tab on a configured model reopens as it was, no notice", async () => {
    const s = runSetup(true);
    const id = await s.manager.restoreTab(rt("l7", 1, { localModel: "other" }));
    expect(s.manager.model.tabs().tabs.find((x) => x.id === id)?.model).toBe("other");
    expect(
      s.manager
        .log(id)
        ?.all()
        .some((e) => e.type === "notice"),
    ).toBe(false);
  });

  const usage = (used: number, size = 1_000_000) => ({
    kind: "update" as const,
    data: {
      sessionId: FAKE_SESSION,
      update: {
        sessionUpdate: "usage_update",
        used,
        size,
        _meta: { "_claude/model": "claude-opus-5-5" },
      },
    },
  });
  const reading = { used: 250_000, size: 1_000_000, model: "claude-opus-5-5" };

  test("a reloaded tab shows its saved context reading at once and keeps it in the record", async () => {
    const s = runSetup();
    await s.manager.open();
    await s.manager.restoreTab(rt("s7", 1, { context: reading }));
    expect(s.manager.model.active()?.view.context()).toMatchObject({ ...reading, percent: 25 });
    expect(s.last()?.[0]?.context).toEqual(reading);
  });

  test("a reloaded tab opened beside a used one shows its saved reading too", async () => {
    const s = runSetup();
    const first = await s.manager.open();
    await s.manager.controller(first)?.prompt("hi");
    await s.manager.restoreTab(rt("s9", 1, { context: { used: 500, size: 1000 } }));
    expect(s.manager.model.active()?.view.context().percent).toBe(50);
  });

  test("the restored reading is display only: no usage event, no activity stamp", async () => {
    const s = runSetup();
    await s.manager.open();
    const id = await s.manager.restoreTab(rt("s7", 1, { context: reading }));
    const events = s.manager.log(id)?.all() ?? [];
    expect(events.some((e) => e.type === "context_restored")).toBe(true);
    expect(events.some((e) => e.type === "usage")).toBe(false);
    expect(s.manager.model.active()?.view.activity().lastUpdateAt).toBeUndefined();
  });

  test("a live usage update replaces the restored reading, saved at the turn end", async () => {
    const s = runSetup(false, {
      turns: [{ steps: [usage(400_000), agentText("ok")] }],
      newSession: { response: { sessionId: "first", configOptions: [] } },
    });
    await s.manager.open();
    const id = await s.manager.restoreTab(rt(FAKE_SESSION, 1, { context: reading }));
    expect(s.manager.model.active()?.view.context().percent).toBe(25);
    await s.manager.controller(id)?.prompt("hi");
    expect(s.manager.model.active()?.view.context().percent).toBe(40);
    expect(s.last()?.[0]?.context).toEqual({ ...reading, used: 400_000 });
  });

  test("streaming usage updates write the record once, at the turn end", async () => {
    const s = runSetup(false, {
      turns: [{ steps: [usage(100), usage(200), usage(300), agentText("ok")] }],
    });
    const id = await s.manager.open();
    await s.manager.controller(id)?.prompt("hi");
    const withReading = s.syncs.filter((tabs) => tabs[0]?.context !== undefined);
    expect(withReading).toHaveLength(1);
    expect(withReading[0]?.[0]?.context).toEqual({
      used: 300,
      size: 1_000_000,
      model: "claude-opus-5-5",
    });
  });

  test("a restored local tab keeps its preset size; only the used tokens come back", async () => {
    const s = runSetup(true);
    await s.manager.open();
    await s.manager.restoreTab(
      rt("l9", 1, { localModel: "coder", context: { used: 32_768, size: 200_000 } }),
    );
    await settle();
    expect(s.manager.model.active()?.view.context()).toMatchObject({
      used: 32_768,
      size: 65_536,
      local: true,
      percent: 50,
    });
  });

  test("a live usage during the resume replay wins over the saved reading in the record", async () => {
    const s = runSetup(false, {
      newSession: { response: { sessionId: "first", configOptions: [] } },
      loadSession: { response: {}, replay: [usage(400_000)] },
    });
    await s.manager.open();
    await s.manager.restoreTab(rt(FAKE_SESSION, 1, { context: reading }));
    expect(s.manager.model.active()?.view.context().percent).toBe(40);
    expect(s.last()?.[0]?.context).toEqual({ ...reading, used: 400_000 });
  });

  const replacing = () =>
    runSetup(false, {
      newSession: { response: { sessionId: "next", configOptions: [] } },
      turns: [{ steps: [] }],
    });

  test("/clear starts without the old reading", async () => {
    const s = replacing();
    await s.manager.open();
    const id = await s.manager.restoreTab(
      rt(FAKE_SESSION, 1, { earlier: ["s0"], context: reading }),
    );
    expect(s.manager.model.active()?.view.context().percent).toBe(25);
    expect(s.last()?.[0]?.context).toEqual(reading);
    await s.manager.clear(id);
    expect(s.manager.model.active()?.view.context().percent).toBeUndefined();
    expect(s.last()?.[0]).toBeDefined();
    expect(s.last()?.[0]).not.toHaveProperty("context");
  });

  test("a handoff starts without the old reading", async () => {
    const s = replacing();
    await s.manager.open();
    const id = await s.manager.restoreTab(rt(FAKE_SESSION, 1, { context: reading }));
    expect(s.manager.model.active()?.view.context().percent).toBe(25);
    expect(s.last()?.[0]?.context).toEqual(reading);
    await s.manager.continueWith(id, "Starter");
    expect(s.manager.model.active()?.view.context().percent).toBeUndefined();
    expect(s.last()?.[0]).toBeDefined();
    expect(s.last()?.[0]).not.toHaveProperty("context");
  });

  test("restoreTab opens a local tab on its model", async () => {
    const s = runSetup(true);
    await s.manager.open();
    await s.manager.controller(s.manager.model.active()?.id ?? "")?.prompt("hi");
    const id = await s.manager.restoreTab(rt("l9", 1, { localModel: "coder" }));
    const t = s.manager.model.tabs().tabs.find((x) => x.id === id);
    expect(t).toMatchObject({ profile: "local", sessionId: "l9" });
    expect(s.last()?.at(-1)).toMatchObject({ sessionId: "l9", localModel: "coder" });
  });
});

describe("recap block", () => {
  const saved = async (root: string, sessionId: string, extra: Record<string, unknown> = {}) => {
    const log = createEventLog({ now: () => 7 });
    const writer = createRigLogWriter({ log, root });
    log.appendAll([
      { type: "session_ready", sessionId, configOptions: [] },
      {
        type: "observer_result",
        sessionId,
        model: "m",
        overview: "o",
        assumptions: [],
        summaries: {},
        recap: "Wiring the recap block.",
        openLoops: ["Write the docs"],
        ...extra,
      },
      {
        type: "plan",
        sessionId,
        entries: [{ content: "Fix the tests", status: "pending" }],
      },
    ] as RigEventBody[]);
    await writer.dispose();
  };
  const tabOf = (sessionId: string): RunTab => ({ sessionId, earlier: [], lastActiveAt: 1 });
  const recaps = (s: ReturnType<typeof setup>, id: string) =>
    (s.manager.log(id)?.all() ?? []).flatMap((e) => (e.type === "recap" ? [e] : []));

  test("a restored tab shows the block after the replay", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-recap-"));
    await saved(root, "a");
    const s = setup({}, root);
    const id = await s.manager.restoreTab(tabOf("a"));
    const log = s.manager.log(id)?.all() ?? [];
    const at = log.findIndex((e) => e.type === "recap");
    expect(at).toBeGreaterThan(log.findIndex((e) => e.type === "observer_result"));
    // The saved task list comes back too (the adapter's replay has none), so its open task counts.
    expect(recaps(s, id)).toMatchObject([
      {
        sessionId: "a",
        recap: "Wiring the recap block.",
        loops: ["Fix the tests", "Write the docs"],
      },
    ]);
    await s.manager.close(id);
  });

  test("a restored run shows one block per restored tab", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-recap-"));
    await saved(root, "a");
    await saved(root, "b");
    const s = setup({}, root);
    await s.manager.restoreRun({
      v: 1,
      id: "old",
      cwd: "/repo",
      pid: 1,
      startedAt: 1,
      updatedAt: 1,
      tabs: [tabOf("a"), tabOf("b")],
    });
    const counts = s.manager.model.tabs().tabs.map((t) => recaps(s, t.id).length);
    expect(counts).toEqual([1, 1]);
    await Promise.all(s.manager.model.tabs().tabs.map((t) => s.manager.close(t.id)));
  });

  test("the same block is never repeated; a change shows it again", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-recap-"));
    await saved(root, "a");
    const s = setup({}, root);
    const id = await s.manager.restoreTab(tabOf("a"));
    expect(s.manager.showRecap(id, true)).toBe(false);
    s.manager.log(id)?.append({
      type: "plan",
      sessionId: "a",
      entries: [{ content: "Something new", status: "pending" }],
    });
    expect(s.manager.showRecap(id, true)).toBe(true);
    expect(recaps(s, id)).toHaveLength(2);
    await s.manager.close(id);
  });

  test("with an idle check, only a return after the idle time shows the block", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-recap-"));
    await saved(root, "a");
    const s = setup({}, root);
    const id = await s.manager.open({ resumeSessionId: "a" });
    const idle = (lastInputAt: number | undefined) => ({
      now: 100_000,
      lastInputAt,
      idleMs: 50_000,
    });
    expect(s.manager.showRecap(id, idle(90_000))).toBe(false);
    expect(s.manager.showRecap(id, idle(10_000))).toBe(true);
    expect(s.manager.showRecap(id, idle(10_000))).toBe(false);
    await s.manager.close(id);
  });

  test("nothing is added with no recap and no loops, or for an unknown tab", async () => {
    const s = setup();
    const id = await s.manager.open();
    expect(s.manager.showRecap(id, true)).toBe(false);
    expect(s.manager.showRecap("nope", true)).toBe(false);
    expect(recaps(s, id)).toHaveLength(0);
    await s.manager.close(id);
  });

  test("clearing the tab forgets the shown block", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-recap-"));
    await saved(root, "a");
    const s = setup({}, root);
    const id = await s.manager.restoreTab(tabOf("a"));
    await s.manager.clear(id);
    // The fresh session has nothing to recap, but its key is gone, not carried over.
    expect(s.manager.showRecap(id, true)).toBe(false);
    s.manager.log(id)?.append({
      type: "plan",
      sessionId: s.manager.controller(id)?.sessionId ?? "",
      entries: [{ content: "Fix the tests", status: "pending" }],
    });
    expect(s.manager.showRecap(id, true)).toBe(true);
    await s.manager.close(id);
  });

  test("restoring into a pristine active tab ends its log with the block", async () => {
    const root = mkdtempSync(join(tmpdir(), "rig-recap-"));
    await saved(root, "a");
    const s = setup({}, root);
    const first = await s.manager.open();
    await s.manager.restoreRun({
      v: 1,
      id: "old",
      cwd: "/repo",
      pid: 1,
      startedAt: 1,
      updatedAt: 1,
      tabs: [tabOf("a")],
    });
    expect(s.manager.model.tabs().tabs.map((t) => t.id)).toEqual([first]);
    expect(s.manager.log(first)?.all().at(-1)).toMatchObject({ type: "recap", sessionId: "a" });
    await s.manager.close(first);
  });
});

describe("a local tab waiting on its model", () => {
  const limits = { firstOutputMs: 300_000, stallMs: 120_000, toolMs: 900_000 };

  /** One preflight call: a model waiting to be ready, with its progress line and signal. */
  interface Wait {
    model: string;
    signal: AbortSignal;
    report(text: string | undefined): void;
    ready(): void;
  }

  function downloadSetup() {
    const localFake = new FakeAgent({ turns: [{ steps: [agentText("done")] }] });
    const waits: Wait[] = [];
    const timers: Array<{ run: () => void; ms: number }> = [];
    const manager = createRoot(() =>
      createTabManager({
        launch: new FakeAgent().launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        local: {
          launch: () => localFake.launch,
          preflight: (model, report, signal) =>
            new Promise((resolve) => {
              waits.push({ model, signal, report, ready: () => resolve(undefined) });
              signal.addEventListener("abort", () => resolve(undefined), { once: true });
            }),
          models: ["unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M", "acme/Tiny-GGUF:Q4_K_M"],
          limits,
          timers: {
            set: (run, ms) => {
              const t = { run, ms };
              timers.push(t);
              return t;
            },
            clear: (t) => {
              const i = timers.indexOf(t as (typeof timers)[number]);
              if (i !== -1) timers.splice(i, 1);
            },
          },
        },
      }),
    );
    const BIG = "unsloth/Qwen3.6-35B-A3B-GGUF:UD-Q4_K_M";
    const progressOf = (id: string) => manager.model.progress()[id];
    return { localFake, waits, timers, manager, BIG, progressOf };
  }

  test("the tab opens at once and shows the download's progress under its display name", async () => {
    const s = downloadSetup();
    const opening = s.manager.open({ local: { model: s.BIG } });
    await settle();
    expect(s.manager.model.tabs().tabs).toMatchObject([{ id: "tab-1", title: "Qwen3.6-35B-A3B" }]);
    expect(s.waits[0]?.model).toBe(s.BIG);
    s.waits[0]?.report("downloading Qwen3.6-35B-A3B 34%");
    expect(s.progressOf("tab-1")).toBe("downloading Qwen3.6-35B-A3B 34%");
    s.waits[0]?.ready();
    await opening;
    expect(s.progressOf("tab-1")).toBeUndefined();
  });

  test("the prompt is held (not sent, no watchdog) until the model is ready, then sent", async () => {
    const s = downloadSetup();
    const opening = s.manager.open({ local: { model: s.BIG } });
    await settle();
    const sent = s.manager.controller("tab-1")?.prompt("do it");
    await settle();
    const types = () =>
      s.manager
        .log("tab-1")
        ?.all()
        .map((e) => e.type);
    expect(types()).toContain("prompt_queued");
    expect(types()).not.toContain("user_prompt");
    expect(s.localFake.launches).toBe(0);
    expect(s.timers).toEqual([]);
    s.waits[0]?.ready();
    await opening;
    await sent;
    await settle();
    expect(types()).toContain("user_prompt");
    expect(s.localFake.prompts.map((p) => JSON.stringify(p))).toEqual([
      expect.stringContaining("do it"),
    ]);
  });

  test("closing the tab mid-download aborts it, launches nothing and drops the held prompt", async () => {
    const s = downloadSetup();
    void s.manager.open({ local: { model: s.BIG } });
    await settle();
    void s.manager.controller("tab-1")?.prompt("do it");
    await settle();
    await s.manager.close("tab-1");
    await settle();
    expect(s.waits[0]?.signal.aborted).toBe(true);
    expect(s.localFake.launches).toBe(0);
    expect(s.manager.log("tab-1")).toBeUndefined();
    expect(s.manager.model.progress()["tab-1"]).toBeUndefined();
  });

  test("switching model mid-download cancels this tab's download and starts the new model's", async () => {
    const s = downloadSetup();
    void s.manager.open({ local: { model: s.BIG } });
    await settle();
    const switching = s.manager.switchLocalModel("tab-1", "acme/Tiny-GGUF:Q4_K_M");
    await settle();
    expect(s.waits[0]?.signal.aborted).toBe(true);
    expect(s.waits).toHaveLength(2);
    expect(s.waits[1]).toMatchObject({ model: "acme/Tiny-GGUF:Q4_K_M" });
    expect(s.waits[1]?.signal.aborted).toBe(false);
    expect(s.manager.model.tabs().tabs[0]).toMatchObject({ title: "Tiny" });
    s.waits[0]?.report("downloading Qwen3.6-35B-A3B 50%");
    expect(s.manager.model.progress()["tab-1"]).toBeUndefined();
    s.waits[1]?.report("downloading Tiny 5%");
    expect(s.manager.model.progress()["tab-1"]).toBe("downloading Tiny 5%");
    s.waits[1]?.ready();
    await switching;
    expect(s.localFake.launches).toBe(1);
  });

  test("a preflight problem still shows as a retry row", async () => {
    const localFake = new FakeAgent();
    const manager = createRoot(() =>
      createTabManager({
        launch: new FakeAgent().launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        local: {
          launch: () => localFake.launch,
          preflight: async () => "Couldn't get Tiny: HTTP 500",
          models: ["acme/Tiny-GGUF:Q4_K_M"],
          limits,
        },
      }),
    );
    const id = await manager.open({ local: { model: "acme/Tiny-GGUF:Q4_K_M" } });
    expect(manager.log(id)?.all()).toContainEqual(
      expect.objectContaining({ type: "failure", message: "Couldn't get Tiny: HTTP 500" }),
    );
    expect(localFake.launches).toBe(0);
  });
});

describe("open loops file", () => {
  function loopsSetup(onWarn?: (m: string) => void) {
    const root = mkdtempSync(join(tmpdir(), "rig-open-loops-"));
    const fake = new FakeAgent({ turns: [{ steps: [agentText("ok")] }, { steps: [] }] });
    const localFake = new FakeAgent({ turns: [{ steps: [agentText("ok")] }] });
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        projectRoot: root,
        now: () => new Date(2026, 10, 17, 12).getTime(),
        ...(onWarn ? { onWarn } : {}),
        local: {
          launch: () => localFake.launch,
          preflight: () => undefined,
          models: ["coder"],
          limits: { firstOutputMs: 300_000, stallMs: 120_000, toolMs: 900_000 },
        },
      }),
    );
    return { root, manager };
  }
  const file = (root: string) => join(root, ".rig", "open-loops.md");
  const plan = (sessionId: string) =>
    ({
      type: "plan",
      sessionId,
      entries: [
        { content: "Fix the tests", status: "pending" },
        { content: "Done already", status: "completed" },
      ],
    }) as RigEventBody;
  const observed = (sessionId: string, recap?: string) =>
    ({
      type: "observer_result",
      sessionId,
      model: "m",
      overview: "o",
      assumptions: [],
      summaries: {},
      ...(recap === undefined ? {} : { recap }),
      openLoops: ["Write the docs"],
    }) as RigEventBody;

  test("a Claude tab's turn end writes its loops under the observer's recap", async () => {
    const s = loopsSetup();
    const id = await s.manager.open();
    const sid = s.manager.controller(id)?.sessionId ?? "";
    s.manager.log(id)?.appendAll([plan(sid), observed(sid, "Wiring the loops.")]);
    await s.manager.controller(id)?.prompt("hi");
    const text = readFileSync(file(s.root), "utf8");
    expect(text).toContain("## Wiring the loops. · 2026-11-17");
    expect(text).toContain(`<!-- session: ${sid} at: `);
    expect(text).toContain("- [ ] Fix the tests\n- [ ] Write the docs\n");
    expect(text).not.toContain("Done already");
    await s.manager.close(id);
  });

  test("the observer's result after the last turn end still writes its loops", async () => {
    const s = loopsSetup();
    const id = await s.manager.open();
    const sid = s.manager.controller(id)?.sessionId ?? "";
    await s.manager.controller(id)?.prompt("hi");
    expect(existsSync(file(s.root))).toBe(false);
    s.manager.log(id)?.append(observed(sid, "Answering one question."));
    const text = readFileSync(file(s.root), "utf8");
    expect(text).toContain("## Answering one question. · 2026-11-17");
    expect(text).toContain("- [ ] Write the docs\n");
    await s.manager.close(id);
  });

  test("with no recap the heading is the session title, else Untitled session", async () => {
    const s = loopsSetup();
    const id = await s.manager.open();
    const sid = s.manager.controller(id)?.sessionId ?? "";
    s.manager.log(id)?.appendAll([plan(sid)]);
    await s.manager.controller(id)?.prompt("hi");
    expect(readFileSync(file(s.root), "utf8")).toContain("## Untitled session · ");
    s.manager.log(id)?.append({ type: "session_info", sessionId: sid, title: "Loops work" });
    await s.manager.controller(id)?.prompt("again");
    expect(readFileSync(file(s.root), "utf8")).toContain("## Loops work · ");
    await s.manager.close(id);
  });

  test("no loops and no section: nothing is written", async () => {
    const s = loopsSetup();
    const id = await s.manager.open();
    await s.manager.controller(id)?.prompt("hi");
    expect(existsSync(file(s.root))).toBe(false);
    await s.manager.close(id);
  });

  test("a local tab's turn end writes nothing", async () => {
    const s = loopsSetup();
    const id = await s.manager.open({ local: { model: "coder" } });
    const sid = s.manager.controller(id)?.sessionId ?? "";
    s.manager.log(id)?.appendAll([plan(sid)]);
    await s.manager.controller(id)?.prompt("hi");
    s.manager.log(id)?.append(observed(sid));
    expect(existsSync(file(s.root))).toBe(false);
    await s.manager.close(id);
  });

  test("a disk error is a warning, never a crash", async () => {
    const warnings: string[] = [];
    const s = loopsSetup((m) => warnings.push(m));
    writeFileSync(join(s.root, ".rig"), "");
    const id = await s.manager.open();
    const sid = s.manager.controller(id)?.sessionId ?? "";
    s.manager.log(id)?.appendAll([plan(sid)]);
    await s.manager.controller(id)?.prompt("hi");
    expect(warnings.some((w) => w.startsWith("open-loops.md:"))).toBe(true);
    await s.manager.close(id);
  });
});

describe("context breakdown probe (HUD lot)", () => {
  const REPORT = {
    model: "claude-opus-5-5",
    used: 66_000,
    size: 1_000_000,
    groups: {
      messages: 25_300,
      system: 4_500,
      tools: 21_000,
      memory: 4_100,
      skills: 11_000,
      buffer: 33_000,
    },
  };
  const ok = (text: string): Turn => ({ steps: [agentText(text)] });
  const paused = (): Turn => ({ steps: [{ kind: "pause" }] });

  /**
   * A tab manager whose probe records each measure (with every controller's status at the call)
   * and whose timers and clock move only on `advance`. `answer` may hold a measure open.
   */
  function probeSetup(
    turns: Turn[] = [ok("one"), ok("two"), ok("three"), ok("four")],
    answer: () => Promise<typeof REPORT | undefined> = async () => REPORT,
  ) {
    const fake = new FakeAgent({ turns });
    let clock = 1_000_000;
    const pending = new Set<{ run: () => void; at: number }>();
    const measures: Array<{ sessionId: string; cwd: string; statuses: string[] }> = [];
    const manager = createRoot(() =>
      createTabManager({
        launch: fake.launch,
        cwd: "/repo",
        onEmpty: () => {},
        onWaitingStart: () => {},
        schedule: (run) => run(),
        now: () => clock,
        context: {
          measure: (sessionId, cwd) => {
            measures.push({
              sessionId,
              cwd,
              statuses: manager.controllers().map((c) => c.status),
            });
            return answer();
          },
        },
        contextTimers: {
          set: (run, ms) => {
            const timer = { run, at: clock + ms };
            pending.add(timer);
            return timer;
          },
          clear: (handle) => void pending.delete(handle as { run: () => void; at: number }),
        },
        local: {
          launch: () => new FakeAgent({ turns: [ok("local")] }).launch,
          preflight: () => undefined,
          models: ["coder"],
          limits: { firstOutputMs: 300_000, stallMs: 120_000, toolMs: 900_000 },
        },
      }),
    );
    return {
      fake,
      manager,
      measures,
      pending,
      now: () => clock,
      /** Moves the clock and runs the timers that came due. */
      advance: (ms: number) => {
        clock += ms;
        for (const timer of [...pending]) {
          if (timer.at > clock) continue;
          pending.delete(timer);
          timer.run();
        }
      },
    };
  }

  test("an idle turn_end on a Claude tab measures its session in the tab's cwd; the breakdown lands", async () => {
    const s = probeSetup();
    const id = await s.manager.open();
    await settle();
    // A new session has nothing to measure until its first turn ends.
    expect(s.measures).toHaveLength(0);
    await s.manager.controller(id)?.prompt("hi");
    await settle();
    expect(s.measures).toEqual([{ sessionId: FAKE_SESSION, cwd: "/repo", statuses: ["ready"] }]);
    expect(s.manager.breakdown(id)).toEqual({ ...REPORT, at: s.now() });
  });

  test("never mid-turn: a turn still running is not measured until it ends", async () => {
    const s = probeSetup([paused()]);
    const id = await s.manager.open();
    const turn = s.manager.controller(id)?.prompt("hi");
    await settle();
    s.advance(10 * 60_000);
    expect(s.measures).toHaveLength(0);
    s.fake.release();
    await turn;
    await settle();
    expect(s.measures).toHaveLength(1);
    expect(s.measures[0]?.statuses).toEqual(["ready"]);
  });

  test("local tabs are never measured", async () => {
    const s = probeSetup();
    const id = await s.manager.open({ local: { model: "coder" } });
    await s.manager.controller(id)?.prompt("hi");
    await settle();
    const resumed = await s.manager.restoreTab({
      sessionId: "l7",
      localModel: "coder",
      earlier: [],
      lastActiveAt: 1,
    });
    await settle();
    s.advance(10 * 60_000);
    expect(s.measures).toHaveLength(0);
    expect(s.manager.breakdown(id)).toBeUndefined();
    expect(s.manager.breakdown(resumed)).toBeUndefined();
  });

  test("turns inside two minutes collapse into one deferred measure at the window's end", async () => {
    const s = probeSetup();
    const id = await s.manager.open();
    await s.manager.controller(id)?.prompt("one");
    await settle();
    expect(s.measures).toHaveLength(1);
    s.advance(20_000);
    await s.manager.controller(id)?.prompt("two");
    s.advance(20_000);
    await s.manager.controller(id)?.prompt("three");
    await settle();
    expect(s.measures).toHaveLength(1);
    expect(s.pending.size).toBe(1);
    s.advance(CONTEXT_PROBE_MS - 40_000 - 1);
    expect(s.measures).toHaveLength(1);
    s.advance(1);
    await settle();
    expect(s.measures).toHaveLength(2);
    s.advance(10 * 60_000);
    expect(s.measures).toHaveLength(2);
  });

  test("a deferred measure that comes due mid-turn is skipped and runs after the next idle turn_end", async () => {
    const s = probeSetup([ok("one"), ok("two"), paused()]);
    const id = await s.manager.open();
    await s.manager.controller(id)?.prompt("one");
    s.advance(30_000);
    await s.manager.controller(id)?.prompt("two");
    await settle();
    expect(s.pending.size).toBe(1);
    const turn = s.manager.controller(id)?.prompt("three");
    await settle();
    s.advance(CONTEXT_PROBE_MS);
    expect(s.measures).toHaveLength(1);
    s.fake.release();
    await turn;
    await settle();
    expect(s.measures).toHaveLength(2);
    expect(s.measures[1]?.statuses).toEqual(["ready"]);
  });

  test("a resumed session is measured once, AFTER_LOAD_PROBE_DELAY_MS after it is ready", async () => {
    const s = probeSetup();
    await s.manager.resume("s7");
    await settle();
    expect(s.measures).toHaveLength(0);
    s.advance(AFTER_LOAD_PROBE_DELAY_MS - 1);
    expect(s.measures).toHaveLength(0);
    s.advance(1);
    await settle();
    expect(s.measures.map((m) => m.sessionId)).toEqual(["s7"]);
    s.advance(10 * 60_000);
    expect(s.measures).toHaveLength(1);
  });

  test("a tab brought back by a reload (into the pristine tab) is measured once, after the delay", async () => {
    const s = probeSetup();
    await s.manager.open();
    await s.manager.restoreTab({ sessionId: "s7", earlier: [], lastActiveAt: 1 });
    await settle();
    expect(s.measures).toHaveLength(0);
    s.advance(AFTER_LOAD_PROBE_DELAY_MS);
    await settle();
    expect(s.measures.map((m) => m.sessionId)).toEqual(["s7"]);
  });

  test("a turn ending inside the after-load delay doesn't add a second measure", async () => {
    const s = probeSetup();
    const id = await s.manager.resume("s7");
    await settle();
    s.advance(5_000);
    await s.manager.controller(id)?.prompt("hi");
    await settle();
    expect(s.measures).toHaveLength(0);
    s.advance(AFTER_LOAD_PROBE_DELAY_MS - 5_000);
    await settle();
    expect(s.measures).toHaveLength(1);
  });

  test("closing the tab cancels the after-load measure", async () => {
    const s = probeSetup();
    await s.manager.open();
    const id = await s.manager.resume("s7");
    await settle();
    await s.manager.close(id);
    expect(s.pending.size).toBe(0);
    s.advance(AFTER_LOAD_PROBE_DELAY_MS);
    await settle();
    expect(s.measures).toHaveLength(0);
  });

  test("quitting (the sessions shut down) before the delay ends measures nothing", async () => {
    const s = probeSetup();
    await s.manager.resume("s7");
    await settle();
    await Promise.all(s.manager.controllers().map((c) => c.shutdown()));
    s.advance(AFTER_LOAD_PROBE_DELAY_MS);
    await settle();
    expect(s.measures).toHaveLength(0);
  });

  test("a result for a session the tab no longer holds is dropped", async () => {
    let finish: (r: typeof REPORT) => void = () => {};
    const s = probeSetup([ok("one")], () => new Promise((resolve) => (finish = resolve)));
    const id = await s.manager.open();
    await s.manager.controller(id)?.prompt("hi");
    await settle();
    expect(s.measures).toHaveLength(1);
    await s.manager.clear(id);
    finish(REPORT);
    await settle();
    expect(s.manager.breakdown(id)).toBeUndefined();
  });

  test("/clear resets the breakdown", async () => {
    const s = probeSetup();
    const id = await s.manager.open();
    await s.manager.controller(id)?.prompt("hi");
    await settle();
    expect(s.manager.breakdown(id)).toBeDefined();
    await s.manager.clear(id);
    expect(s.manager.breakdown(id)).toBeUndefined();
  });

  test("closing a tab cancels its deferred measure", async () => {
    const s = probeSetup();
    const id = await s.manager.open();
    await s.manager.controller(id)?.prompt("one");
    await s.manager.controller(id)?.prompt("two");
    await settle();
    expect(s.pending.size).toBe(1);
    await s.manager.close(id);
    expect(s.pending.size).toBe(0);
    s.advance(10 * 60_000);
    expect(s.measures).toHaveLength(1);
  });

  test("nothing from the probe enters the tab's log or reaches the tab's adapter", async () => {
    let finish: (r: typeof REPORT) => void = () => {};
    const s = probeSetup([ok("one")], () => new Promise((resolve) => (finish = resolve)));
    const id = await s.manager.open();
    await s.manager.controller(id)?.prompt("hi");
    await settle();
    const before = s.manager.log(id)?.all().length;
    finish(REPORT);
    await settle();
    expect(s.manager.breakdown(id)).toBeDefined();
    expect(s.manager.log(id)?.all().length).toBe(before);
    expect(s.fake.prompts).toHaveLength(1);
  });
});
