import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { bundledPlugins } from "../../../src/app/boot.tsx";
import { probesShutdown } from "../../../src/app/probes.ts";
import { RELOAD_EXIT } from "../../../src/app/supervisor.ts";
import { BUNDLE_SOURCE_DIR } from "../../../src/bundle/files.ts";
import { readRuns } from "../../../src/persist/runs.ts";
import { start, stopRigs } from "../../support/boot.ts";
import { contextTurn, FAKE_SESSION, FakeAgent } from "../../support/fake-agent.ts";

afterEach(stopRigs);

/** The screen trails the tab by a frame, and /reload asks first while it still shows a turn. */
const turnOver = ({ rig, frameWhere }: Awaited<ReturnType<typeof start>>) =>
  frameWhere(
    () =>
      rig.tabs.model.tabs().tabs[0]?.status !== "running" &&
      !rig.tabs.model.active()?.view.info().busy,
  );

test("the first Claude tab loads the bundled plugin; the side adapter gets none", async () => {
  const side = new FakeAgent();
  const { fake, rig, frameWhere } = await start("normal-turn", undefined, {
    launchUsage: () => side.launch,
  });
  await frameWhere(
    () => rig.tabs.controllers()[0]?.status === "ready" && side.newParams.length > 0,
  );
  expect((fake.newParams[0] as { _meta: unknown })._meta).toMatchObject({
    claudeCode: { options: { plugins: [{ type: "local", path: BUNDLE_SOURCE_DIR }] } },
  });
  expect(side.newParams).toHaveLength(1);
  const { claudeCode } = (side.newParams[0] as { _meta: { claudeCode: object } })._meta;
  expect(claudeCode).not.toHaveProperty("options");
});

describe("bundledPlugins", () => {
  test("the unpacked folder is the one plugin dir", () => {
    expect(bundledPlugins(() => "/h/bundled/abc")).toEqual({ dirs: ["/h/bundled/abc"] });
  });

  test("an unpack failure becomes a notice and no plugin dirs", () => {
    expect(
      bundledPlugins(() => {
        throw new Error("EACCES: permission denied, mkdir '/h/bundled'");
      }),
    ).toEqual({
      dirs: [],
      notice:
        "Couldn't unpack Rig's bundled skills: EACCES: permission denied, mkdir '/h/bundled'.",
    });
  });
});

test("starts a session through the injected launch and shows its model", async () => {
  const { fake, frameWhere } = await start();
  const f = await frameWhere((frame) => /claude · (?!starting)/.test(frame));
  expect(fake.launches).toBe(1);
  expect(f).not.toContain("claude · starting");
});

test("a typed prompt reaches the agent and its reply streams into the transcript", async () => {
  const { fake, setup, rig, frameWhere } = await start();
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  await setup.mockInput.typeText("say hi");
  setup.mockInput.pressEnter();
  await frameWhere(() => fake.prompts.length === 1);
  expect(JSON.stringify(fake.prompts[0])).toContain("say hi");
  const f = await frameWhere((frame) => frame.includes("│  say hi"));
  expect(f).toContain("│  say hi");
});

test("a prompt typed while the fresh-start draft is written cancels the draft turn first", async () => {
  const update = (u: unknown) => ({
    kind: "update" as const,
    data: { sessionId: FAKE_SESSION, update: u },
  });
  const fake = new FakeAgent({
    turns: [
      {
        steps: [
          update({
            sessionUpdate: "plan",
            entries: [{ content: "Build it", status: "completed", priority: "medium" }],
          }),
        ],
      },
      { steps: [{ kind: "pause" }] },
      { steps: [] },
    ],
  });
  const { setup, rig, frameWhere } = await start(fake);
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  await setup.mockInput.typeText("go");
  setup.mockInput.pressEnter();
  await frameWhere((f) => f.includes("Writing starter prompt"));
  setup.mockInput.pressTab(); // back to the input
  await setup.mockInput.typeText("next");
  setup.mockInput.pressEnter();
  await frameWhere(() => fake.prompts.length === 3);
  expect(fake.cancels).toHaveLength(1);
  expect(JSON.stringify(fake.prompts[2])).toContain("next");
  const log = rig.tabs.log(rig.tabs.model.active()?.id ?? "")?.all() ?? [];
  const closed = log.findIndex((e) => e.type === "fresh_start" && e.phase === "closed");
  const next = log.findIndex((e) => e.type === "user_prompt" && e.text === "next");
  expect(closed).toBeGreaterThan(-1);
  expect(closed).toBeLessThan(next);
  expect(await frameWhere((f) => !f.includes("fresh start"))).not.toContain("fresh start");
});

for (const [name, keys] of [
  ["run", ["f"]],
  ["tab", ["right", "f"]],
] as const) {
  test(`f on a ${name} whose tab fails to resume sends no draft request and says so`, async () => {
    const home = mkdtempSync(join(tmpdir(), "rig-home-"));
    mkdirSync(join(home, "runs"));
    writeFileSync(
      join(home, "runs", "old.json"),
      JSON.stringify({
        v: 1,
        id: "old",
        cwd: "/repo",
        pid: process.pid,
        startedAt: 1,
        updatedAt: 1,
        tabs: [{ sessionId: "gone", earlier: [], lastActiveAt: 1 }],
      }),
    );
    const fake = new FakeAgent({ loadSession: { error: RequestError.resourceNotFound("gone") } });
    const { setup, rig, frameWhere } = await start(fake, home);
    await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
    await setup.mockInput.typeText("/resume");
    setup.mockInput.pressEnter();
    await frameWhere((f) => f.includes("1 tab"));
    for (const key of keys) {
      if (key === "right") setup.mockInput.pressArrow("right");
      else await setup.mockInput.typeText(key);
    }
    const f = await frameWhere((x) => x.includes("no fresh start"));
    expect(f).toContain("That tab didn't come back, so there's no fresh start.");
    expect(fake.loadParams).toHaveLength(1);
    expect(fake.prompts).toHaveLength(0);
  });
}

test("an Other answer typed in the question window reaches the agent", async () => {
  const { fake, setup, rig, frameWhere } = await start("question");
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  await setup.mockInput.typeText("ask");
  setup.mockInput.pressEnter();
  await frameWhere((f) => f.includes("Other"));
  const rows = setup.captureCharFrame();
  const otherNumber = /(\d)\. Other/.exec(rows)?.[1] ?? "3";
  await setup.mockInput.typeText(otherNumber);
  await setup.renderOnce();
  for (const ch of "Use DuckDB") {
    await setup.mockInput.typeText(ch);
    await setup.renderOnce();
  }
  expect(await frameWhere((f) => f.includes("Use DuckDB"))).toContain("Use DuckDB");
  setup.mockInput.pressEnter();
  await frameWhere(() => fake.elicitationResponses.length > 0);
  expect(JSON.stringify(fake.elicitationResponses[0])).toContain("Use DuckDB");
});

test("console output goes to the debug log while the UI is up, and comes back after", async () => {
  const original = console.error;
  const { rig } = await start();
  console.error("Error handling notification");
  expect(console.error).not.toBe(original);
  expect(rig.debug.lines().some((l) => l.includes("Error handling notification"))).toBe(true);
  await rig.shutdown.run(0);
  expect(console.error).toBe(original);
});

test("shutdown ends the session, destroys the renderer and exits", async () => {
  const { fake, rig, exits, setup } = await start();
  await rig.shutdown.run(0);
  expect(exits).toEqual([0]);
  expect(fake.terminations).toBeGreaterThanOrEqual(1);
  expect(setup.renderer.isDestroyed).toBe(true);
});

test("the probes' shutdown entry closes the context probe (its fork) before the side adapter", async () => {
  const order: string[] = [];
  let finishContext = () => {};
  const entry = probesShutdown(
    {
      close: () =>
        new Promise<void>((resolve) => {
          order.push("context");
          finishContext = () => {
            order.push("context closed");
            resolve();
          };
        }),
    },
    { close: async () => void order.push("side") },
  );
  const done = entry.shutdown();
  await Bun.sleep(1);
  expect(order).toEqual(["context"]);
  finishContext();
  await done;
  expect(order).toEqual(["context", "context closed", "side"]);
});

test("after a Claude turn the side adapter forks the tab's session for /context; the tab sees nothing", async () => {
  // The side session's turns in order: `/usage` at the tab's ready, then `/context` on the fork.
  const side = new FakeAgent({ turns: [{ steps: [] }, contextTurn("fake-fork-1")] });
  const { fake, setup, rig, frameWhere, exits } = await start("normal-turn", undefined, {
    launchUsage: () => side.launch,
  });
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  await setup.mockInput.typeText("say hi");
  setup.mockInput.pressEnter();
  const id = rig.tabs.model.active()?.id ?? "";
  await frameWhere(() => rig.tabs.breakdown(id) !== undefined, 5000);
  const sessionId = rig.tabs.controller(id)?.sessionId;
  expect(side.forkParams).toEqual([{ sessionId, cwd: "/repo", mcpServers: [] }]);
  expect(rig.tabs.breakdown(id)?.used).toBe(66_000);
  expect(fake.prompts).toHaveLength(1);
  expect(
    rig.tabs
      .log(id)
      ?.all()
      .some((e) => JSON.stringify(e).includes("Context Usage")),
  ).toBe(false);
  await rig.shutdown.run(0);
  expect(exits).toEqual([0]);
  expect(side.sessionCalls).toContain("delete:fake-fork-1");
});

test("/reload leaves the run id for the supervisor, exits with the reload code, and the run comes back", async () => {
  const home = mkdtempSync(join(tmpdir(), "rig-home-"));
  const reloadFile = join(home, "reload");
  const first = await start("normal-turn", home, { reloadFile });
  await first.frameWhere(() => first.rig.tabs.controllers()[0]?.status === "ready");
  const sessionId = first.rig.tabs.controllers()[0]?.sessionId;
  // A session joins its run with its first prompt.
  await first.setup.mockInput.typeText("hi");
  first.setup.mockInput.pressEnter();
  await first.frameWhere(() => readRuns(home).length > 0);
  await turnOver(first);
  await first.setup.mockInput.typeText("/reload");
  first.setup.mockInput.pressEnter();
  await first.rig.shutdown.done;
  expect(first.exits).toEqual([RELOAD_EXIT]);
  const runId = readFileSync(reloadFile, "utf8");
  expect(readRuns(home).map((r) => r.id)).toContain(runId);

  const second = await start("normal-turn", home, { restoreRunId: runId });
  const f = await second.frameWhere((frame) => frame.includes("Rig reloaded."));
  expect(f).toContain("Rig reloaded.");
  expect(second.rig.tabs.controllers()[0]?.sessionId).toBe(sessionId);
});

test("without the supervisor, /reload says how to restart instead", async () => {
  const { setup, rig, exits, frameWhere } = await start();
  await frameWhere(() => rig.tabs.controllers()[0]?.status === "ready");
  await setup.mockInput.typeText("/reload");
  setup.mockInput.pressEnter();
  expect(await frameWhere((f) => f.includes("Reload needs the rig launcher"))).toContain(
    "quit and run rig again",
  );
  expect(exits).toEqual([]);
});

describe("own-copy notice", () => {
  function ownDo(text: string) {
    const dir = mkdtempSync(join(tmpdir(), "rig-claude-"));
    mkdirSync(join(dir, "skills/do"), { recursive: true });
    writeFileSync(join(dir, "skills/do/SKILL.md"), text);
    return dir;
  }
  const NOTICE = "is used, not Rig's bundled one";

  test("a differing own /do shows one notice at the top of the first tab", async () => {
    const claude = ownDo("my own");
    const { frameWhere } = await start("normal-turn", undefined, {
      env: { RIG_HOME: mkdtempSync(join(tmpdir(), "rig-home-")), CLAUDE_CONFIG_DIR: claude },
    });
    const f = await frameWhere((frame) => frame.includes("Your own /do"));
    expect(f).toContain("Your own /do in");
    // Where the message wraps depends on how long the system's temp path is.
    const thread = f.split("\n").map((line) => line.split("│")[0]?.trim());
    expect(thread.join(" ")).toContain(NOTICE);
  });

  test("/reload restores the run with the startup notices next to Rig reloaded.", async () => {
    const home = mkdtempSync(join(tmpdir(), "rig-home-"));
    const reloadFile = join(home, "reload");
    const env = { RIG_HOME: home, CLAUDE_CONFIG_DIR: ownDo("my own") };
    const first = await start("normal-turn", home, { reloadFile, env });
    await first.frameWhere(() => first.rig.tabs.controllers()[0]?.status === "ready");
    await first.setup.mockInput.typeText("hi");
    first.setup.mockInput.pressEnter();
    await first.frameWhere(() => readRuns(home).length > 0);
    await turnOver(first);
    await first.setup.mockInput.typeText("/reload");
    first.setup.mockInput.pressEnter();
    await first.rig.shutdown.done;
    const runId = readFileSync(reloadFile, "utf8");

    const second = await start("normal-turn", home, { restoreRunId: runId, env });
    const f = await second.frameWhere(
      (frame) => frame.includes("Rig reloaded.") && frame.includes("Your own /do"),
    );
    expect(f).toContain("Rig reloaded.");
    expect(f).toContain("Your own /do in");
  });
});

test("the HUD's version line shows Rig's commit and Claude Code's version", async () => {
  const { setup, frameWhere } = await start("normal-turn", undefined, {
    sourceDir: join(import.meta.dir, "../../../src"),
    claudeRun: async () => ({ exitCode: 0, stdout: "2.1.354 (Claude Code)\n", stderr: "" }),
  });
  setup.resize(200, 70);
  // The two are read side by side, so wait for both.
  const line = /RIG v\d+\.\d+\.\d+ {3,}[0-9a-f]{7,} · \d+ \w{3} {3,}CLAUDE CODE 2\.1\.354/;
  expect(await frameWhere((frame) => line.test(frame))).toMatch(line);
});

describe("missing-plugins offer", () => {
  const OFFER = "/do works best with these Claude Code plugins";
  /**
   * A fake `claude`: plugin list shows only planning-with-files; every other call succeeds. `calls`
   * leaves out the HUD's `--version`.
   */
  function fakeClaude(failInstall?: string) {
    const calls: string[] = [];
    const run = async (args: string[]) => {
      const key = args.join(" ");
      if (key === "--version") {
        return { exitCode: 0, stdout: "2.1.354 (Claude Code)\n", stderr: "" };
      }
      calls.push(key);
      if (key === "plugin list --json") {
        return { exitCode: 0, stdout: "[]", stderr: "" };
      }
      if (key === "plugin marketplace list --json") {
        return { exitCode: 0, stdout: JSON.stringify([{ name: "marketingskills" }]), stderr: "" };
      }
      if (failInstall && key.startsWith(`plugin install ${failInstall}`)) {
        return { exitCode: 1, stdout: "", stderr: "no network\n" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    };
    return { run, calls };
  }

  test("offers the missing ones; y installs them and says so in the tab", async () => {
    const claude = fakeClaude();
    const home = mkdtempSync(join(tmpdir(), "rig-home-"));
    const { setup, frameWhere } = await start("normal-turn", home, { claudeRun: claude.run });
    let f = await frameWhere((frame) => frame.includes("claude code plugins"));
    expect(f).toContain("plugins: planning-with-");
    expect(f).toContain("files, marketing-skills. Install");
    setup.mockInput.pressTab();
    await setup.mockInput.typeText("y");
    f = await frameWhere((frame) => frame.includes("Installed "));
    expect(f).toContain("Installed planning-with-files, marketing-skills. New sessions have");
    expect(claude.calls).toEqual([
      "plugin list --json",
      "plugin marketplace list --json",
      "plugin marketplace add OthmanAdi/planning-with-files",
      "plugin install planning-with-files@planning-with-files -s user --json",
      "plugin install marketing-skills@marketingskills -s user --json",
    ]);
    expect(existsSync(join(home, "plugin-offer.json"))).toBe(false);
  });

  test("an install failure is a notice and leaves no declined file", async () => {
    const claude = fakeClaude("planning-with-files");
    const home = mkdtempSync(join(tmpdir(), "rig-home-"));
    const { setup, frameWhere } = await start("normal-turn", home, { claudeRun: claude.run });
    await frameWhere((frame) => frame.includes("claude code plugins"));
    setup.mockInput.pressTab();
    await setup.mockInput.typeText("y");
    const f = await frameWhere((frame) => frame.includes("Couldn't install"));
    expect(f).toContain("Couldn't install planning-with-files: no network.");
    expect(f).toContain("Installed marketing-skills.");
    expect(existsSync(join(home, "plugin-offer.json"))).toBe(false);
  });

  test("n writes the declined file, and the next start doesn't ask or list plugins", async () => {
    const home = mkdtempSync(join(tmpdir(), "rig-home-"));
    const first = await start("normal-turn", home, { claudeRun: fakeClaude().run });
    await first.frameWhere((frame) => frame.includes("claude code plugins"));
    first.setup.mockInput.pressTab();
    await first.setup.mockInput.typeText("n");
    await first.frameWhere(() => existsSync(join(home, "plugin-offer.json")));
    expect(JSON.parse(readFileSync(join(home, "plugin-offer.json"), "utf8")).declined).toBe(true);

    const again = fakeClaude();
    const second = await start("normal-turn", home, { claudeRun: again.run });
    const f = await second.frameWhere((frame) => frame.includes(OFFER), 300);
    expect(f).not.toContain(OFFER);
    expect(again.calls).toEqual([]);
  });

  test("no claude path and no runner: no offer", async () => {
    const { frameWhere } = await start("normal-turn");
    const f = await frameWhere((frame) => frame.includes(OFFER), 300);
    expect(f).not.toContain(OFFER);
  });
});
