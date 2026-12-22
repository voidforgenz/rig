import { describe, expect, test } from "bun:test";
import { openLoops, recapBlock, recapKey, shouldShowRecap } from "../../../src/state/recap.ts";

const min = 60_000;

describe("openLoops", () => {
  test("unfinished tasks first, then observed, deduped", () => {
    const tasks = [
      { content: "Write tests", status: "pending" as const },
      { content: "Done thing", status: "completed" as const },
      { content: "Ship  it", status: "in_progress" as const },
    ];
    expect(openLoops(tasks, ["write TESTS", "Check docs", "ship it"])).toEqual([
      "Write tests",
      "Ship  it",
      "Check docs",
    ]);
  });
  test("empty inputs", () => {
    expect(openLoops([], [])).toEqual([]);
  });
});

describe("recapBlock", () => {
  test("caps loops at 5", () => {
    const loops = ["a", "b", "c", "d", "e", "f", "g"];
    expect(recapBlock("sum", loops)?.loops).toEqual(["a", "b", "c", "d", "e"]);
  });
  test("undefined when both empty", () => {
    expect(recapBlock(undefined, [])).toBeUndefined();
  });
  test("loops only or recap only", () => {
    expect(recapBlock(undefined, ["x"])).toEqual({ loops: ["x"] });
    expect(recapBlock("hi", [])).toEqual({ recap: "hi", loops: [] });
  });
});

describe("recapKey", () => {
  test("changes with recap or loops, stable otherwise", () => {
    const a = recapKey({ recap: "hi", loops: ["x", "y"] });
    expect(recapKey({ recap: "hi", loops: ["x", "y"] })).toBe(a);
    expect(recapKey({ recap: "hi!", loops: ["x", "y"] })).not.toBe(a);
    expect(recapKey({ recap: "hi", loops: ["x"] })).not.toBe(a);
    expect(recapKey({ recap: "hi", loops: ["x", "z"] })).not.toBe(a);
    expect(recapKey({ recap: "hi", loops: ["xy"] })).not.toBe(
      recapKey({ recap: "hi", loops: ["x", "y"] }),
    );
  });
});

describe("shouldShowRecap", () => {
  const base = { now: 100 * min, idleMs: 15 * min, key: "k2", lastShownKey: "k1" };
  test("false under idle threshold", () => {
    expect(shouldShowRecap({ ...base, lastInputAt: 100 * min - 14 * min })).toBe(false);
  });
  test("false when key already shown", () => {
    expect(shouldShowRecap({ ...base, lastInputAt: 0, key: "k1" })).toBe(false);
  });
  test("true at threshold with new key", () => {
    expect(shouldShowRecap({ ...base, lastInputAt: 100 * min - 15 * min })).toBe(true);
  });
  test("true when never typed", () => {
    expect(shouldShowRecap({ ...base, lastInputAt: undefined })).toBe(true);
  });
});
