import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import {
  type ContextProbeOptions,
  createContextProbe,
  FORK_SETTLE_MS,
} from "../../../src/session/context-probe.ts";
import { createSessionController } from "../../../src/session/controller.ts";
import { createSideAdapter, SIDE_LOG_KEEP } from "../../../src/session/side-adapter.ts";
import { createUsageProbe } from "../../../src/session/usage-probe.ts";
import { createEventLog } from "../../../src/state/event-log.ts";
import { contextTurn, FakeAgent, type FakeScript, type Turn } from "../../support/fake-agent.ts";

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

const FORK = "fake-fork-1";
const TAB = "tab-session";

type Timing = Pick<
  ContextProbeOptions,
  "timeoutMs" | "cleanupTimeoutMs" | "closeBudgetMs" | "sleep" | "forks"
>;

/** An in-memory fork store: `saved` is what is on disk; `left` are a previous run's ids. */
function memoryForks(left: string[] = []) {
  const saved = new Set(left);
  const leftover = new Set(left);
  return {
    saved,
    add: (id: string) => void saved.add(id),
    remove: (id: string) => {
      saved.delete(id);
      leftover.delete(id);
    },
    leftovers: () => [...leftover],
  };
}

/** The settle wait is recorded in the fake's call order and moves a test clock; nothing sleeps. */
function setup(script: FakeScript, timing: Timing = {}, frozenClock = false) {
  const fake = new FakeAgent(script);
  const cwd = join(mkdtempSync(join(tmpdir(), "rig-ctx-")), "usage-probe");
  const reports: string[] = [];
  const report = (m: string) => reports.push(m);
  const clock = { t: 0 };
  const side = createSideAdapter({ launch: fake.launch, cwd, report });
  const probe = createContextProbe({
    side,
    report,
    now: () => clock.t,
    sleep: async (ms) => {
      fake.sessionCalls.push(`sleep:${ms}`);
      if (!frozenClock) clock.t += ms;
    },
    ...timing,
  });
  return { fake, reports, side, probe, clock };
}

const prompted = (fake: FakeAgent) =>
  fake.prompts.map((p) => {
    const q = p as { sessionId: string; prompt: Array<{ text: string }> };
    return `${q.sessionId}:${q.prompt[0]?.text}`;
  });

const deletesOf = (fake: FakeAgent, id: string) =>
  fake.sessionCalls.filter((c) => c === `delete:${id}`).length;

/** The fork's removal: close, the settle wait, delete. */
const removal = (id: string) => [`close:${id}`, `sleep:${FORK_SETTLE_MS}`, `delete:${id}`];

describe("context probe (fork, /context, remove)", () => {
  test("forks the tab's session, asks /context on the fork, answers the report; then close, wait, delete", async () => {
    const s = setup({ turns: [contextTurn(FORK)] });
    expect(await s.probe.measure(TAB, "/project")).toEqual(REPORT);
    expect(s.fake.forkParams).toEqual([{ sessionId: TAB, cwd: "/project", mcpServers: [] }]);
    expect(prompted(s.fake)).toEqual([`${FORK}:/context`]);
    await s.probe.close();
    // close() sweeps due ids only; this fork's delete is newer than a settle time.
    expect(s.fake.sessionCalls).toEqual([`fork:${FORK}`, ...removal(FORK)]);
    expect(s.reports).toEqual([]);
    await s.side.close();
  });

  test("takes the last complete report when the reply arrives twice", async () => {
    const older = contextTurn(FORK, "## Context Usage\n\n**Tokens:** 1k / 1m (0%)").steps;
    const turn: Turn = { steps: [...older.slice(0, 1), ...contextTurn(FORK).steps.slice(1)] };
    const s = setup({ turns: [turn] });
    expect(await s.probe.measure(TAB, "/project")).toEqual(REPORT);
    await s.side.close();
  });

  test("a failed prompt is reported and the fork still removed", async () => {
    const s = setup({
      turns: [{ steps: [], error: RequestError.internalError(undefined, "turn broke") }],
    });
    expect(await s.probe.measure(TAB, "/project")).toBeUndefined();
    expect(s.reports.join("\n")).toContain("turn broke");
    await s.probe.close();
    expect(s.fake.sessionCalls.slice(0, 4)).toEqual([`fork:${FORK}`, ...removal(FORK)]);
    await s.side.close();
  });

  test("a reply that isn't a report is reported and the fork still removed", async () => {
    const s = setup({ turns: [contextTurn(FORK, "hello")] });
    expect(await s.probe.measure(TAB, "/project")).toBeUndefined();
    expect(s.reports.join("\n")).toContain("wasn't a context report");
    await s.probe.close();
    expect(s.fake.sessionCalls.slice(0, 4)).toEqual([`fork:${FORK}`, ...removal(FORK)]);
    await s.side.close();
  });

  test("times out: reports, removes the fork (ending its turn), answers undefined", async () => {
    const s = setup({ turns: [{ steps: [{ kind: "pause" }] }] }, { timeoutMs: 20 });
    expect(await s.probe.measure(TAB, "/project")).toBeUndefined();
    expect(s.reports.join("\n")).toContain("timed out");
    await s.probe.close();
    expect(s.fake.sessionCalls.slice(0, 4)).toEqual([`fork:${FORK}`, ...removal(FORK)]);
    // The fork is gone; the side adapter stayed up for the next probe.
    expect(s.fake.terminations).toBe(0);
    await s.side.close();
  });

  test("a fork that never answers times out, then the side adapter is stopped", async () => {
    const s = setup(
      { forkSession: { steps: [{ kind: "pause" }] } },
      { timeoutMs: 20, cleanupTimeoutMs: 20 },
    );
    expect(await s.probe.measure(TAB, "/project")).toBeUndefined();
    await Bun.sleep(60);
    expect(s.reports.join("\n")).toContain("timed out");
    expect(s.reports.join("\n")).toContain("fork never answered");
    expect(s.fake.terminations).toBe(1);
    await s.side.close();
  });

  test("a failed fork is reported; nothing to remove", async () => {
    const s = setup({ forkSession: { error: RequestError.internalError(undefined, "no fork") } });
    expect(await s.probe.measure(TAB, "/project")).toBeUndefined();
    expect(s.reports.join("\n")).toContain("no fork");
    await s.probe.close();
    expect(s.fake.sessionCalls).toEqual([]);
    expect(s.fake.prompts).toEqual([]);
    await s.side.close();
  });

  test("a failed delete is reported, never thrown, and the fork stays on the sweep list", async () => {
    const s = setup({
      turns: [contextTurn(FORK), contextTurn("fake-fork-2")],
      deleteSession: { error: RequestError.internalError(undefined, "delete broke") },
    });
    expect(await s.probe.measure(TAB, "/project")).toEqual(REPORT);
    expect(await s.probe.measure(TAB, "/project")).toEqual(REPORT);
    await s.probe.close();
    // Fork 1 stays listed while its deletes fail: removal, the second measure's sweep, and close()'s
    // sweep (due by then: fork 2's settle wait moved the clock). Fork 2: its removal.
    expect(deletesOf(s.fake, FORK)).toBe(3);
    expect(deletesOf(s.fake, "fake-fork-2")).toBe(1);
    expect(s.reports.filter((r) => r.includes("delete broke"))).toHaveLength(4);
    await s.side.close();
  });

  test("concurrent measures run one fork at a time", async () => {
    const s = setup({
      turns: [
        { steps: [{ kind: "pause" }, ...contextTurn(FORK).steps] },
        contextTurn("fake-fork-2"),
      ],
    });
    const first = s.probe.measure("tab-a", "/a");
    const second = s.probe.measure("tab-b", "/b");
    await Bun.sleep(20);
    expect(s.fake.forkParams).toHaveLength(1);
    s.fake.release();
    expect(await first).toEqual(REPORT);
    expect(await second).toEqual(REPORT);
    expect(s.fake.forkParams.map((p) => (p as { sessionId: string }).sessionId)).toEqual([
      "tab-a",
      "tab-b",
    ]);
    // The first fork was removed (and swept) before the second was made.
    const calls = s.fake.sessionCalls;
    expect(calls.slice(0, 6)).toEqual([
      `fork:${FORK}`,
      ...removal(FORK),
      `delete:${FORK}`,
      "fork:fake-fork-2",
    ]);
    await s.side.close();
  });

  test("the sweep re-deletes the last fork at the next measure, then lets it go", async () => {
    const s = setup({ turns: [contextTurn(FORK), contextTurn("fake-fork-2")] });
    await s.probe.measure(TAB, "/project");
    await Bun.sleep(10); // fork 1's removal ends
    s.clock.t += FORK_SETTLE_MS; // the next measure comes a settle time after the delete
    await s.probe.measure(TAB, "/project");
    await s.probe.close();
    // Removal, plus one sweep that ran in time: fork 1 isn't swept at close.
    expect(deletesOf(s.fake, FORK)).toBe(2);
    expect(s.fake.sessionCalls.indexOf(`delete:${FORK}`, 4)).toBeLessThan(
      s.fake.sessionCalls.indexOf("fork:fake-fork-2"),
    );
    // Fork 2: its removal only; at close its delete isn't a settle time old.
    expect(deletesOf(s.fake, "fake-fork-2")).toBe(1);
    await s.side.close();
  });

  test("a swept id is let go after three sweeps even if none came a settle time late", async () => {
    const s = setup({ turns: [1, 2, 3, 4].map((n) => contextTurn(`fake-fork-${n}`)) }, {}, true);
    for (let i = 0; i < 4; i++) await s.probe.measure(TAB, "/project");
    await s.probe.close();
    // The removal plus measures 2, 3 and 4's sweeps; close() no longer sweeps it.
    expect(deletesOf(s.fake, FORK)).toBe(4);
    await s.side.close();
  });

  test("a closed probe answers undefined and forks nothing", async () => {
    const s = setup({ turns: [contextTurn(FORK)] });
    await s.probe.close();
    expect(await s.probe.measure(TAB, "/project")).toBeUndefined();
    expect(s.fake.launches).toBe(0);
    expect(s.fake.forkParams).toEqual([]);
    await s.side.close();
  });

  test("close() stops waiting for a measure in flight and removes its fork", async () => {
    const s = setup({ turns: [{ steps: [{ kind: "pause" }, ...contextTurn(FORK).steps] }] });
    const measuring = s.probe.measure(TAB, "/project");
    await Bun.sleep(10);
    await s.probe.close(); // the /context turn is still paused: close doesn't wait for it
    expect(await measuring).toBeUndefined();
    expect(s.fake.sessionCalls).toEqual([`fork:${FORK}`, ...removal(FORK)]);
    expect(s.reports).toEqual([]);
    await s.side.close();
  });

  test("close() while the fork is still being made doesn't wait for it", async () => {
    const s = setup(
      { forkSession: { steps: [{ kind: "pause" }] } },
      { cleanupTimeoutMs: 20, closeBudgetMs: 1000 },
    );
    const measuring = s.probe.measure(TAB, "/project");
    await Bun.sleep(10);
    const started = performance.now();
    await s.probe.close();
    expect(performance.now() - started).toBeLessThan(500);
    expect(await measuring).toBeUndefined();
    // No id yet: nothing to remove (the accepted cost), and the adapter is left to the window.
    expect(s.fake.sessionCalls).toEqual([]);
    expect(s.fake.terminations).toBe(0);
    await s.side.close();
  });

  test("close() with no fork id yet returns at once, not after the clean-up or close budget", async () => {
    // Default clean-up wait (5 s) and a 1 s budget: close must not sit on the fork still being made.
    const s = setup({ forkSession: { steps: [{ kind: "pause" }] } }, { closeBudgetMs: 1000 });
    const measuring = s.probe.measure(TAB, "/project");
    await Bun.sleep(10);
    const started = performance.now();
    await s.probe.close();
    expect(performance.now() - started).toBeLessThan(300);
    expect(await measuring).toBeUndefined();
    expect(s.reports).toEqual([]);
    await s.side.close();
  });

  test("a long run of measures keeps the side log bounded", async () => {
    const n = 50;
    const turns = Array.from({ length: n }, (_, i) => contextTurn(`fake-fork-${i + 1}`));
    const s = setup({ turns });
    for (let i = 0; i < n; i++) expect(await s.probe.measure(TAB, "/project")).toEqual(REPORT);
    await s.probe.close();
    expect(s.side.log.all().length).toBeLessThanOrEqual(SIDE_LOG_KEEP);
    expect(s.reports).toEqual([]);
    await s.side.close();
  });

  test("a fork id is saved as soon as the fork answers and dropped once the sweep confirms its delete", async () => {
    const forks = memoryForks();
    const s = setup(
      {
        turns: [
          { steps: [{ kind: "pause" }, ...contextTurn(FORK).steps] },
          contextTurn("fake-fork-2"),
        ],
      },
      { forks },
    );
    const measuring = s.probe.measure(TAB, "/project");
    await Bun.sleep(10);
    // The /context turn is still running: the fork is already on disk.
    expect([...forks.saved]).toEqual([FORK]);
    s.fake.release();
    expect(await measuring).toEqual(REPORT);
    await Bun.sleep(10); // the removal ends
    // Deleted once, but not yet confirmed by a sweep a settle time later: still saved.
    expect([...forks.saved]).toEqual([FORK]);
    s.clock.t += FORK_SETTLE_MS;
    await s.probe.measure(TAB, "/project");
    expect(forks.saved.has(FORK)).toBe(false);
    await s.side.close();
  });

  test("a fork still unconfirmed at close stays saved for the next run", async () => {
    const forks = memoryForks();
    const s = setup({ turns: [contextTurn(FORK)] }, { forks });
    await s.probe.measure(TAB, "/project");
    await s.probe.close(); // its delete isn't a settle time old: not swept at close
    expect([...forks.saved]).toEqual([FORK]);
    await s.side.close();
  });

  test("an id let go after MAX_SWEEPS is dropped from the store", async () => {
    const forks = memoryForks();
    const s = setup(
      { turns: [1, 2, 3, 4].map((n) => contextTurn(`fake-fork-${n}`)) },
      { forks },
      true,
    );
    for (let i = 0; i < 4; i++) await s.probe.measure(TAB, "/project");
    expect(forks.saved.has(FORK)).toBe(false);
    await s.probe.close();
    await s.side.close();
  });

  test("a previous run's forks are closed, settled and deleted on the first measure, then dropped", async () => {
    const forks = memoryForks(["old-1", "old-2"]);
    const s = setup({ turns: [contextTurn(FORK), contextTurn("fake-fork-2")] }, { forks });
    expect(await s.probe.measure(TAB, "/project")).toEqual(REPORT);
    expect(s.fake.sessionCalls.slice(0, 6)).toEqual([
      "close:old-1",
      "close:old-2",
      `sleep:${FORK_SETTLE_MS}`,
      "delete:old-1",
      "delete:old-2",
      `fork:${FORK}`,
    ]);
    expect(forks.saved.has("old-1")).toBe(false);
    expect(forks.saved.has("old-2")).toBe(false);
    // Only once per run.
    await Bun.sleep(10);
    await s.probe.measure(TAB, "/project");
    expect(deletesOf(s.fake, "old-1")).toBe(1);
    await s.side.close();
  });

  test("a previous run's fork whose delete fails stays saved", async () => {
    const forks = memoryForks(["old-1"]);
    const s = setup(
      {
        turns: [contextTurn(FORK)],
        deleteSession: { error: RequestError.internalError(undefined, "delete broke") },
      },
      { forks },
    );
    await s.probe.measure(TAB, "/project");
    expect(forks.saved.has("old-1")).toBe(true);
    await s.side.close();
  });

  test("close() sweeps the forks whose delete is a settle time old", async () => {
    const s = setup({ turns: [contextTurn(FORK)] });
    await s.probe.measure(TAB, "/project");
    await Bun.sleep(10); // the removal ends
    s.clock.t += FORK_SETTLE_MS;
    await s.probe.close();
    expect(s.fake.sessionCalls).toEqual([`fork:${FORK}`, ...removal(FORK), `delete:${FORK}`]);
    await s.side.close();
  });

  test("close() gives up after its budget and reports what it left", async () => {
    const s = setup(
      { turns: [{ steps: [{ kind: "pause" }] }] },
      { closeBudgetMs: 30, sleep: () => new Promise(() => {}) }, // the settle wait never ends
    );
    const measuring = s.probe.measure(TAB, "/project");
    await Bun.sleep(10);
    const started = performance.now();
    await s.probe.close();
    expect(performance.now() - started).toBeLessThan(500);
    expect(await measuring).toBeUndefined();
    expect(s.reports.join("\n")).toContain(`close ran out of time; left: ${FORK}`);
    expect(s.fake.sessionCalls).toEqual([`fork:${FORK}`, `close:${FORK}`]);
    await s.side.close();
  });

  test("close() after the side adapter was dropped starts nothing", async () => {
    const s = setup({ turns: [contextTurn(FORK)] });
    await s.probe.measure(TAB, "/project");
    await Bun.sleep(10);
    s.clock.t += FORK_SETTLE_MS;
    s.side.drop();
    await s.probe.close();
    expect(s.fake.launches).toBe(1);
    expect(deletesOf(s.fake, FORK)).toBe(1);
    expect(s.reports.join("\n")).toContain("no live side adapter at close");
    await s.side.close();
  });

  test("a permission request on the fork is cancelled, never answered", async () => {
    const s = setup({
      turns: [
        {
          steps: [
            {
              kind: "permission",
              data: {
                sessionId: FORK,
                toolCall: { toolCallId: "t1", title: "Write" },
                options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
              },
            },
            ...contextTurn(FORK).steps,
          ],
        },
      ],
    });
    expect(await s.probe.measure(TAB, "/project")).toEqual(REPORT);
    expect(s.fake.permissionResponses).toEqual([{ outcome: { outcome: "cancelled" } }]);
    await s.side.close();
  });

  test("shares the side adapter with the usage probe: one process, nothing in any tab's log", async () => {
    const usageReply: Turn = {
      steps: [
        {
          kind: "update",
          data: {
            sessionId: "fake-session",
            update: {
              sessionUpdate: "agent_message_chunk",
              messageId: "u1",
              content: { type: "text", text: "## Usage\n\n**Weekly · all models** — **39%**\n" },
            },
          },
        },
      ],
    };
    const s = setup({ turns: [usageReply, contextTurn(FORK)] });
    const usage = createUsageProbe({ side: s.side });

    // A tab on its own adapter, as Rig runs it.
    const tabFake = new FakeAgent({ turns: [{ steps: [] }] });
    const tabLog = createEventLog();
    const tab = createSessionController({ log: tabLog, launch: tabFake.launch, cwd: "/project" });
    await tab.start();
    await tab.prompt("hi");
    const tabEvents = tabLog.all().length;

    expect(await usage.check()).toBeDefined();
    expect(await s.probe.measure(tab.sessionId ?? "", "/project")).toEqual(REPORT);
    expect(s.fake.launches).toBe(1);
    expect(tabLog.all()).toHaveLength(tabEvents);
    // The fork's reply landed in the side adapter's own log.
    expect(s.side.log.all().some((e) => e.type === "message_chunk" && e.sessionId === FORK)).toBe(
      true,
    );
    await tab.shutdown();
    await s.side.close();
  });
});
