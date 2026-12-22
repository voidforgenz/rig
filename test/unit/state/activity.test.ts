import { describe, expect, test } from "bun:test";
import { initialActivity, reduceActivity } from "../../../src/state/activity.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { stamp } from "../../support/events.ts";

const run = (bodies: RigEventBody[]) => stamp(bodies).reduce(reduceActivity, initialActivity());

describe("activity reducer", () => {
  test("a child session's tool update counts as an update", () => {
    const s = run([{ type: "tool_call", sessionId: "c1", toolCallId: "t", title: "Read" }]);
    expect(s.lastUpdateAt).toBe(1000);
  });

  test("usage and plan count; notice and observer_status do not", () => {
    expect(run([{ type: "usage", sessionId: "m", used: 1, size: 2 }]).lastUpdateAt).toBe(1000);
    expect(run([{ type: "plan", sessionId: "m", entries: [] }]).lastUpdateAt).toBe(1000);
    expect(run([{ type: "notice", message: "x" }]).lastUpdateAt).toBeUndefined();
    expect(
      run([
        { type: "usage", sessionId: "m", used: 1, size: 2 },
        { type: "observer_status", model: "m", status: "online" },
      ]).lastUpdateAt,
    ).toBe(1000);
  });
});
