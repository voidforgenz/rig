import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import {
  initialSubagents,
  reduceSubagents,
  type SubagentsState,
} from "../../../src/state/subagents.ts";
import { stamp } from "../../support/events.ts";
import { translateFixture } from "../../support/fixtures.ts";

const MAIN = "main";

function run(bodies: RigEventBody[]): SubagentsState {
  return stamp(bodies).reduce(reduceSubagents, initialSubagents(MAIN));
}

const started: RigEventBody = {
  type: "subagent",
  sessionId: MAIN,
  childSessionId: "c1",
  title: "Find callers",
  agentType: "Explore",
  state: "running",
};

describe("subagents reducer", () => {
  test("subagent_update creates a running entry with start time", () => {
    const state = run([started]);
    expect(state.order).toEqual(["c1"]);
    expect(state.byId.c1).toMatchObject({
      sessionId: "c1",
      parentSessionId: MAIN,
      title: "Find callers",
      agentType: "Explore",
      status: "running",
      startedAt: 1000,
    });
  });

  test("idle with end_turn is done; another stop reason is failed; end time recorded", () => {
    const done = run([
      started,
      {
        type: "subagent",
        sessionId: MAIN,
        childSessionId: "c1",
        state: "idle",
        stopReason: "end_turn",
      },
    ]);
    expect(done.byId.c1).toMatchObject({ status: "done", endedAt: 2000, title: "Find callers" });
    const failed = run([
      started,
      {
        type: "subagent",
        sessionId: MAIN,
        childSessionId: "c1",
        state: "idle",
        stopReason: "refusal",
      },
    ]);
    expect(failed.byId.c1).toMatchObject({ status: "failed", stopReason: "refusal" });
  });

  test("child events feed the peek transcript and the latest tool title", () => {
    const state = run([
      started,
      {
        type: "tool_call",
        sessionId: "c1",
        toolCallId: "t1",
        title: "grep getToken",
        parentToolUseId: "toolu_p",
      },
      { type: "message_chunk", sessionId: "c1", role: "agent", messageId: "m", text: "found" },
    ]);
    const entry = state.byId.c1;
    expect(entry?.lastToolTitle).toBe("grep getToken");
    expect(entry?.parentToolUseId).toBe("toolu_p");
    expect(entry?.transcript.items.map((i) => i.kind)).toEqual(["tool", "agent"]);
  });

  test("session messages record the task and the hand-back", () => {
    const state = run([
      started,
      {
        type: "session_message",
        sessionId: MAIN,
        messageId: "x",
        senderSessionId: MAIN,
        recipientSessionId: "c1",
        text: "task",
      },
      {
        type: "session_message",
        sessionId: "c1",
        messageId: "y",
        senderSessionId: "c1",
        recipientSessionId: MAIN,
        text: "result",
      },
    ]);
    expect(state.byId.c1).toMatchObject({ task: "task", result: "result" });
  });

  test("a child event before its subagent_update creates the entry lazily", () => {
    const state = run([{ type: "tool_call", sessionId: "c2", toolCallId: "t", title: "Read" }]);
    expect(state.byId.c2).toMatchObject({ status: "running", lastToolTitle: "Read" });
  });

  test("main-session events and events without a session leave state untouched", () => {
    const before = run([started]);
    const [main, auth] = stamp(
      [
        { type: "message_chunk", sessionId: MAIN, role: "agent", text: "x" },
        { type: "auth_status", kind: "none" },
      ],
      10,
    );
    expect(reduceSubagents(before, main as never)).toBe(before);
    expect(reduceSubagents(before, auth as never)).toBe(before);
  });

  test("subagents fixture end to end", () => {
    const parent = "aded52b9-5696-44b3-bb41-a60ef0953493";
    const state = stamp(translateFixture("subagents")).reduce(
      reduceSubagents,
      initialSubagents(parent),
    );
    expect(state.order).toEqual(["a8050d1e521f02b69"]);
    const entry = state.byId.a8050d1e521f02b69;
    expect(entry?.status).toBe("done");
    expect(entry?.task).toContain("getToken");
    expect(entry?.result).toBeTruthy();
    expect(entry?.transcript.items.filter((i) => i.kind === "tool").length).toBe(2);
  });
});
