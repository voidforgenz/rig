import { describe, expect, test } from "bun:test";
import type { PlanEntry } from "../../../src/state/stages.ts";
import { initialTasks, reduceTasks } from "../../../src/state/tasks.ts";
import { stamp } from "../../support/events.ts";

const first = [{ content: "a", status: "pending" as const }];
const second = [{ content: "a", status: "completed" as const }];

describe("tasks reducer", () => {
  test("each plan update replaces the list", () => {
    const state = stamp([
      { type: "plan", sessionId: "m", entries: first },
      { type: "plan", sessionId: "m", entries: second },
    ]).reduce(reduceTasks, initialTasks("m"));
    expect(state.entries).toEqual(second);
  });

  test("carried stages are kept, through a restart's reset too", () => {
    const state = stamp([
      { type: "stages_carried", sessionId: "m", stages: ["design"] },
      { type: "session_reset", sessionId: "m", reason: "restart" },
      { type: "plan", sessionId: "m", entries: first },
    ]).reduce(reduceTasks, initialTasks("m"));
    expect(state.carried).toEqual(["design"]);
    expect(state.entries).toEqual(first);
  });

  test("a subagent's plan does not replace the main session's", () => {
    const state = stamp([
      { type: "plan", sessionId: "m", entries: first },
      { type: "plan", sessionId: "child", entries: second },
    ]).reduce(reduceTasks, initialTasks("m"));
    expect(state.entries).toEqual(first);
  });

  describe("rounds", () => {
    const plan = (entries: PlanEntry[]) => ({ type: "plan" as const, sessionId: "m", entries });
    const other = [{ content: "b", status: "pending" as const }];
    const run = (...events: Parameters<typeof stamp>[0]) =>
      stamp(events).reduce(reduceTasks, initialTasks("m")).round;

    test("a restored plan brings its round with it", () => {
      expect(run({ ...plan(other), savedAt: 5, round: 4 })).toBe(4);
      // The next live plan counts on from there.
      expect(run({ ...plan(second), savedAt: 5, round: 4 }, plan(other))).toBe(5);
    });

    test("starts at 0; the first plan with open work is round 1", () => {
      expect(initialTasks("m").round).toBe(0);
      expect(run(plan(first))).toBe(1);
    });
    test("status updates stay in the round", () => {
      expect(run(plan(first), plan(first), plan(second))).toBe(1);
    });
    test("a new plan after a finished one is the next round", () => {
      expect(run(plan(first), plan(second), plan(other))).toBe(2);
    });
    test("a finished plan sent again does not advance", () => {
      expect(run(plan(first), plan(second), plan(second))).toBe(1);
    });
    test("replacing an unfinished plan stays in the round", () => {
      expect(run(plan(first), plan(other))).toBe(1);
    });
    test("a session reset returns to 0", () => {
      expect(run(plan(first), { type: "session_reset", sessionId: "m", reason: "restart" })).toBe(
        0,
      );
    });
  });

  test("unrelated events return the same state", () => {
    const before = initialTasks("m");
    const [e] = stamp([{ type: "mode", sessionId: "m", modeId: "plan" }]);
    expect(reduceTasks(before, e as never)).toBe(before);
  });
});
