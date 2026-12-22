import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import { initialWaiting, reduceWaiting, type WaitingState } from "../../../src/state/waiting.ts";
import { stamp } from "../../support/events.ts";
import { translateFixture } from "../../support/fixtures.ts";

const S = "m";
const run = (bodies: RigEventBody[]): WaitingState =>
  stamp(bodies).reduce(reduceWaiting, initialWaiting());

const permission = (toolCallId: string, isPlanApproval = false): RigEventBody => ({
  type: "permission_request",
  sessionId: S,
  toolCallId,
  title: isPlanApproval ? "Approve Plan" : `run ${toolCallId}`,
  content: [],
  options: [],
  isPlanApproval,
});

describe("waiting-on-you reducer", () => {
  test("queues permissions, plans and questions in arrival order", () => {
    const state = run([
      permission("p1"),
      permission("p2", true),
      { type: "question", sessionId: S, toolCallId: "q1", message: "Rename?", questions: [] },
    ]);
    expect(state.requests.map((r) => [r.kind, r.toolCallId, r.title])).toEqual([
      ["permission", "p1", "run p1"],
      ["plan", "p2", "Approve Plan"],
      ["question", "q1", "Rename?"],
    ]);
    expect(state.requests[0]?.at).toBe(1000);
  });

  test("outcomes and answers remove their request", () => {
    const state = run([
      permission("p1"),
      { type: "question", sessionId: S, toolCallId: "q1", message: "?", questions: [] },
      { type: "permission_outcome", sessionId: S, toolCallId: "p1", optionId: "allow-once" },
      { type: "question_answer", sessionId: S, toolCallId: "q1", action: "decline" },
    ]);
    expect(state.requests).toEqual([]);
  });

  test("a repeated request replaces rather than duplicates", () => {
    expect(run([permission("p1"), permission("p1")]).requests).toHaveLength(1);
  });

  test("turn end clears anything left waiting", () => {
    expect(
      run([permission("p1"), { type: "turn_end", sessionId: S, stopReason: "cancelled" }]).requests,
    ).toEqual([]);
  });

  test("unrelated events return the same state", () => {
    const before = run([permission("p1")]);
    const [e] = stamp([{ type: "mode", sessionId: S, modeId: "plan" }], 9);
    expect(reduceWaiting(before, e as never)).toBe(before);
    const [stray] = stamp([{ type: "permission_outcome", sessionId: S, toolCallId: "nope" }], 10);
    expect(reduceWaiting(before, stray as never)).toBe(before);
  });

  test("plan-and-permissions fixture: requests open, then close with the turn", () => {
    const events = stamp(translateFixture("plan-and-permissions"));
    const kinds = new Set<string>();
    events.reduce((state, e) => {
      const next = reduceWaiting(state, e);
      for (const r of next.requests) kinds.add(r.kind);
      return next;
    }, initialWaiting());
    expect([...kinds].sort()).toEqual(["permission", "plan"]);
  });
});
