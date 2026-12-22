import { describe, expect, test } from "bun:test";
import type { RigLogRead } from "../../../src/persist/rig-log.ts";
import { summarizeRuns } from "../../../src/persist/run-summaries.ts";
import type { RunRecord, RunTab } from "../../../src/persist/runs.ts";

const tab = (sessionId: string, lastActiveAt: number, earlier: string[] = []): RunTab => ({
  sessionId,
  earlier,
  lastActiveAt,
});
const run = (tabs: RunTab[]): RunRecord => ({
  v: 1,
  id: "r1",
  cwd: "/p",
  pid: 1,
  startedAt: 1,
  updatedAt: 2,
  tabs,
});
const empty: RigLogRead = { records: [], skipped: 0 };
const log = (opts: {
  sessionId?: string;
  childPlan?: { content: string; status: "pending" | "in_progress" | "completed" }[];
  recap?: string;
  observed?: string[];
  plan?: { content: string; status: "pending" | "in_progress" | "completed" }[];
}): RigLogRead => ({
  skipped: 0,
  records: [
    ...(opts.plan
      ? [{ type: "plan" as const, sessionId: opts.sessionId ?? "s", at: 1, entries: opts.plan }]
      : []),
    ...(opts.childPlan
      ? [{ type: "plan" as const, sessionId: "child", at: 1, entries: opts.childPlan }]
      : []),
    {
      type: "observer_result" as const,
      sessionId: opts.sessionId ?? "s",
      at: 2,
      model: "m",
      overview: "o",
      assumptions: [],
      summaries: {},
      ...(opts.recap !== undefined ? { recap: opts.recap } : {}),
      ...(opts.observed ? { openLoops: opts.observed } : {}),
    },
  ],
});

describe("summarizeRuns", () => {
  test("run line is the recap of the most recently active tab", () => {
    const reads: Record<string, RigLogRead> = {
      a: log({ recap: "old tab" }),
      b: log({ recap: "fresh tab" }),
    };
    const [s] = summarizeRuns(
      [run([tab("a", 1), tab("b", 9)])],
      (id) => reads[id] ?? empty,
      new Map(),
    );
    expect(s?.line).toBe("fresh tab");
    expect(s?.tabs.map((t) => t.line)).toEqual(["old tab", "fresh tab"]);
  });

  test("falls back to the title, then Untitled run", () => {
    const titles = new Map([["a", "Fix the bug"]]);
    const [s] = summarizeRuns([run([tab("a", 1), tab("b", 0)])], () => empty, titles);
    expect(s?.tabs[0]?.line).toBe("Fix the bug");
    expect(s?.tabs[1]?.line).toBe("Untitled run");
    expect(s?.line).toBe("Fix the bug");
  });

  test("open loops sum per tab: unfinished tasks plus observed, deduped", () => {
    const reads: Record<string, RigLogRead> = {
      a: log({
        sessionId: "a",
        plan: [
          { content: "write tests", status: "pending" },
          { content: "done thing", status: "completed" },
        ],
        observed: ["Write tests", "check docs"],
      }),
      b: log({
        sessionId: "b",
        plan: [{ content: "ship", status: "in_progress" }],
        childPlan: [{ content: "subagent step", status: "pending" }],
      }),
    };
    const [s] = summarizeRuns(
      [run([tab("a", 1), tab("b", 2)])],
      (id) => reads[id] ?? empty,
      new Map(),
    );
    expect(s?.tabs.map((t) => t.openLoops)).toEqual([2, 1]);
    expect(s?.openLoops).toBe(3);
  });

  test("a tab whose log cannot be read counts 0 loops and uses the title", () => {
    const [s] = summarizeRuns(
      [run([tab("a", 1)])],
      () => {
        throw new Error("boom");
      },
      new Map([["a", "Title"]]),
    );
    expect(s?.openLoops).toBe(0);
    expect(s?.line).toBe("Title");
  });

  test("earlier sessions get the same line rule", () => {
    const reads: Record<string, RigLogRead> = { e1: log({ recap: "was here" }) };
    const [s] = summarizeRuns(
      [run([tab("a", 1, ["e1", "e2"])])],
      (id) => reads[id] ?? empty,
      new Map([["e2", "Second"]]),
    );
    expect(s?.tabs[0]?.earlier).toEqual([
      { sessionId: "e1", line: "was here" },
      { sessionId: "e2", line: "Second" },
    ]);
  });

  test("a run with no tabs gets Untitled run", () => {
    const [s] = summarizeRuns([run([])], () => empty, new Map());
    expect(s?.line).toBe("Untitled run");
    expect(s?.openLoops).toBe(0);
  });
});
