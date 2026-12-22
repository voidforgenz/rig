import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import { groupTools } from "../../../src/state/tool-groups.ts";
import {
  initialTranscript,
  reduceTranscript,
  type TranscriptState,
} from "../../../src/state/transcript.ts";
import { stamp } from "../../support/events.ts";

const S = "m";
const run = (bodies: RigEventBody[]): TranscriptState =>
  stamp(bodies).reduce(reduceTranscript, initialTranscript(S));

type Status = "pending" | "in_progress" | "completed" | "failed";
const tool = (id: string, status: Status = "completed"): RigEventBody => ({
  type: "tool_call",
  sessionId: S,
  toolCallId: id,
  title: `Tool ${id}`,
  status,
});
const done = (id: string): RigEventBody => ({
  type: "tool_call_update",
  sessionId: S,
  toolCallId: id,
  status: "completed",
});
const text = (
  role: "agent" | "thought" | "user",
  body: string,
  messageId: string,
): RigEventBody => ({
  type: "message_chunk",
  sessionId: S,
  role,
  messageId,
  text: body,
});
const permission = (id: string): RigEventBody => ({
  type: "permission_request",
  sessionId: S,
  toolCallId: id,
  title: `Tool ${id}`,
  content: [],
  isPlanApproval: false,
  options: [{ optionId: "allow", name: "Yes", kind: "allow_once" }],
});

describe("groupTools", () => {
  test("consecutive tools between two agent texts make one group", () => {
    const { groups, groupOf } = groupTools(
      run([text("agent", "a", "a1"), tool("t1"), tool("t2"), tool("t3"), text("agent", "b", "a2")]),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.key).toBe("tool:t1");
    expect(groups[0]?.members).toEqual(["tool:t1", "tool:t2", "tool:t3"]);
    expect(groups[0]?.attention).toEqual([]);
    expect(groupOf["tool:t3"]).toBe("tool:t1");
  });

  test("thoughts between two tools join the group; a trailing thought does not", () => {
    const tr = run([
      tool("t1"),
      text("thought", "hm", "th1"),
      tool("t2"),
      text("thought", "x", "th2"),
    ]);
    const { groups } = groupTools(tr);
    expect(groups[0]?.members).toHaveLength(3);
    expect(groups[0]?.members).not.toContain(tr.items[tr.items.length - 1]?.key as string);
  });

  test("a single tool is not a group", () => {
    const { groups, groupOf } = groupTools(run([text("agent", "a", "a1"), tool("t1")]));
    expect(groups).toEqual([]);
    expect(groupOf).toEqual({});
  });

  test("a failed tool and a pending permission stay out of the fold", () => {
    const failed = groupTools(run([tool("t1"), tool("t2", "failed"), tool("t3")])).groups[0];
    expect(failed?.attention).toEqual(["tool:t2"]);
    expect(failed?.members).toEqual(["tool:t1", "tool:t2", "tool:t3"]);
    const waiting = groupTools(
      run([tool("t1"), tool("t2", "pending"), permission("t2"), tool("t3")]),
    );
    expect(waiting.groups[0]?.attention).toEqual(["tool:t2"]);
  });

  test("a user prompt splits runs", () => {
    const { groups } = groupTools(
      run([
        tool("t1"),
        tool("t2"),
        { type: "user_prompt", sessionId: S, text: "next" },
        tool("t3"),
        tool("t4"),
      ]),
    );
    expect(groups.map((g) => g.members)).toEqual([
      ["tool:t1", "tool:t2"],
      ["tool:t3", "tool:t4"],
    ]);
  });

  test("duration is first start to last end; a running group has no end", () => {
    const finished = groupTools(
      run([tool("t1", "in_progress"), tool("t2", "in_progress"), done("t1"), done("t2")]),
    );
    // stamp: t1 starts at 1000, t2 at 2000; t1 ends at 3000, t2 at 4000.
    expect(finished.groups[0]).toMatchObject({ running: false, startedAt: 1000, endedAt: 4000 });
    const live = groupTools(run([tool("t1"), tool("t2", "in_progress")])).groups[0];
    expect(live?.running).toBe(true);
    expect(live?.endedAt).toBeUndefined();
  });
});
