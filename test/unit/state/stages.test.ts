import { describe, expect, test } from "bun:test";
import {
  currentTask,
  doneStages,
  type PlanEntry,
  STAGE_INSTRUCTION,
  STAGES,
  stageOf,
  stageStates,
} from "../../../src/state/stages.ts";

const e = (content: string, status: PlanEntry["status"]): PlanEntry => ({ content, status });

describe("stageOf", () => {
  test.each([
    ["design: x", "design"],
    ["[Design] x", "design"],
    ["[design]: x", "design"],
    ["Architecture - x", "architecture"],
    ["arch: x", "architecture"],
    ["code quality: x", "quality"],
    ["Quality: x", "quality"],
    ["Tests: x", "testing"],
    ["test: x", "testing"],
    ["testing – x", "testing"],
    ["perf: x", "performance"],
    ["  Performance:   x", "performance"],
  ] as const)("%s is %s", (content, stage) => {
    expect(stageOf(content)).toEqual({ stage, text: "x" });
  });

  test.each(["fix the thing", "designing: x", "test-driven rewrite", "redesign: x", ""])(
    "%s has no stage",
    (content) => {
      expect(stageOf(content)).toEqual({ text: content });
    },
  );
});

describe("stageStates", () => {
  test("no entries: every stage is none", () => {
    expect(Object.values(stageStates([]))).toEqual(STAGES.map(() => "none"));
  });

  test("done, current, pending and none", () => {
    const states = stageStates([
      e("design: a", "completed"),
      e("arch: b", "completed"),
      e("arch: c", "in_progress"),
      e("tests: d", "pending"),
    ]);
    expect(states).toEqual({
      design: "done",
      architecture: "current",
      quality: "none",
      testing: "pending",
      performance: "none",
    });
  });

  test("with nothing in progress the first pending entry's stage is current", () => {
    const states = stageStates([e("design: a", "completed"), e("quality: b", "pending")]);
    expect(states.quality).toBe("current");
  });

  test("carried stages show done until this session's own items take them over", () => {
    const states = stageStates([e("tests: d", "in_progress")], ["design", "testing"]);
    expect(states.design).toBe("done");
    expect(states.testing).toBe("current");
    expect(states.architecture).toBe("none");
  });

  test("an untagged current task lights no stage", () => {
    const states = stageStates([e("just do it", "in_progress"), e("tests: d", "pending")]);
    expect(Object.values(states)).not.toContain("current");
    expect(states.testing).toBe("pending");
  });
});

describe("doneStages", () => {
  test("the stages the strip shows done, in stage order; open ones are left out", () => {
    const entries = [e("perf: b", "pending"), e("tests: a", "completed")];
    expect(doneStages(entries)).toEqual(["testing"]);
  });

  test("carried stages stay done unless this session's own todos reopen them", () => {
    const entries = [e("design: a", "pending")];
    expect(doneStages(entries, ["design", "quality"])).toEqual(["quality"]);
  });

  test("no plan and nothing carried: nothing is done", () => {
    expect(doneStages([])).toEqual([]);
  });
});

describe("currentTask", () => {
  test("in_progress wins over an earlier pending", () => {
    expect(currentTask([e("a", "pending"), e("b", "in_progress")])?.content).toBe("b");
  });
  test("else the first pending", () => {
    expect(currentTask([e("a", "completed"), e("b", "pending"), e("c", "pending")])?.content).toBe(
      "b",
    );
  });
  test("all completed or empty has none", () => {
    expect(currentTask([e("a", "completed")])).toBeUndefined();
    expect(currentTask([])).toBeUndefined();
  });
});

test("the instruction names every stage tag", () => {
  for (const tag of ["design:", "architecture:", "quality:", "testing:", "performance:"])
    expect(STAGE_INSTRUCTION).toContain(`\`${tag}\``);
});
