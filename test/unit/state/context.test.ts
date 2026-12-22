import { describe, expect, test } from "bun:test";
import { hudContext, initialContext, reduceContext } from "../../../src/state/context.ts";
import { stamp } from "../../support/events.ts";
import { translateFixture } from "../../support/fixtures.ts";

describe("context reducer", () => {
  test("tracks the latest main-session usage and percent", () => {
    const state = stamp([
      { type: "usage", sessionId: "m", used: 100, size: 1000, model: "opus" },
      {
        type: "usage",
        sessionId: "m",
        used: 250,
        size: 1000,
        cost: { amount: 0.5, currency: "USD" },
      },
      { type: "usage", sessionId: "child", used: 999, size: 1000 },
    ]).reduce(reduceContext, initialContext("m"));
    expect(state).toMatchObject({
      used: 250,
      size: 1000,
      percent: 25,
      model: "opus",
      cost: { amount: 0.5, currency: "USD" },
    });
  });

  test("a restored reading fills an empty state; a later live usage replaces it", () => {
    const restored = stamp([
      { type: "context_restored", sessionId: "m", used: 300, size: 1000, model: "opus" },
    ]).reduce(reduceContext, initialContext("m"));
    expect(restored).toMatchObject({ used: 300, size: 1000, percent: 30, model: "opus" });
    const live = stamp([{ type: "usage", sessionId: "m", used: 400, size: 1000 }]).reduce(
      reduceContext,
      restored,
    );
    expect(live.percent).toBe(40);
  });

  test("a restored reading never overrides a live one, nor a local preset size", () => {
    const live = stamp([
      { type: "usage", sessionId: "m", used: 400, size: 1000 },
      { type: "context_restored", sessionId: "m", used: 300, size: 1000 },
    ]).reduce(reduceContext, initialContext("m"));
    expect(live.used).toBe(400);
    const local = stamp([
      { type: "context_size", sessionId: "m", size: 4000 },
      { type: "context_restored", sessionId: "m", used: 1000, size: 200_000 },
    ]).reduce(reduceContext, initialContext("m"));
    expect(local).toMatchObject({ used: 1000, size: 4000, percent: 25 });
  });

  test("zero size gives no percent", () => {
    const state = stamp([{ type: "usage", sessionId: "m", used: 5, size: 0 }]).reduce(
      reduceContext,
      initialContext("m"),
    );
    expect(state.percent).toBeUndefined();
  });

  test("records the last compaction", () => {
    const state = stamp(translateFixture("compact")).reduce(
      reduceContext,
      initialContext(
        translateFixture("compact").find((e) => e.type === "session_ready")?.sessionId ?? "",
      ),
    );
    expect(state.lastCompaction).toMatchObject({ preTokens: 47115, postTokens: 14284 });
    expect(state.used).toBe(14284);
  });

  test("unrelated events return the same state", () => {
    const before = initialContext("m");
    const [e] = stamp([{ type: "mode", sessionId: "m", modeId: "plan" }]);
    expect(reduceContext(before, e as never)).toBe(before);
  });
});

describe("the HUD's context reading", () => {
  const breakdown = {
    used: 84_400,
    size: 1_000_000,
    groups: { messages: 1, system: 1, tools: 1, memory: 1, skills: 1, buffer: 1 },
    at: 5,
  };

  test("with no usage reading, the probe's tokens line fills the reading", () => {
    expect(hudContext(initialContext("m"), breakdown)).toEqual({
      used: 84_400,
      size: 1_000_000,
      percent: 8.44,
    });
  });

  test("a live usage reading wins over the probe", () => {
    const live = stamp([{ type: "usage", sessionId: "m", used: 250, size: 1000 }]).reduce(
      reduceContext,
      initialContext("m"),
    );
    expect(hudContext(live, breakdown)).toEqual({ used: 250, size: 1000, percent: 25 });
  });

  test("a restored reading counts as a usage reading", () => {
    const restored = stamp([
      { type: "context_restored", sessionId: "m", used: 300, size: 1000 },
    ]).reduce(reduceContext, initialContext("m"));
    expect(hudContext(restored, breakdown)).toEqual({ used: 300, size: 1000, percent: 30 });
  });

  test("no reading and no probe: nothing known", () => {
    expect(hudContext(initialContext("m"), undefined)).toEqual({
      used: undefined,
      size: undefined,
      percent: undefined,
    });
  });
});
