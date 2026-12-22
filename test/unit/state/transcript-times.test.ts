import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import {
  initialTranscript,
  reduceTranscript,
  type TranscriptState,
} from "../../../src/state/transcript.ts";
import { stamp } from "../../support/events.ts";

const S = "m";
const run = (bodies: RigEventBody[]): TranscriptState =>
  stamp(bodies).reduce(reduceTranscript, initialTranscript(S));

const tool = (id: string, status: "in_progress" | "completed"): RigEventBody => ({
  type: "tool_call",
  sessionId: S,
  toolCallId: id,
  title: "Read",
  status,
});
const update = (id: string, status: "in_progress" | "completed"): RigEventBody => ({
  type: "tool_call_update",
  sessionId: S,
  toolCallId: id,
  status,
});
const chunk = (
  role: "agent" | "thought" | "user",
  text: string,
  messageId: string,
): RigEventBody => ({
  type: "message_chunk",
  sessionId: S,
  role,
  messageId,
  text,
});

describe("transcript item times", () => {
  test("a tool gets startedAt on its call and endedAt when it completes", () => {
    const s = run([
      tool("t1", "in_progress"),
      update("t1", "in_progress"),
      update("t1", "completed"),
    ]);
    expect(s.times["tool:t1"]).toEqual({ startedAt: 1000, endedAt: 3000 });
  });

  test("a thought ends when the next item arrives", () => {
    const s = run([
      chunk("thought", "a", "t"),
      chunk("thought", "b", "t"),
      chunk("agent", "x", "a"),
    ]);
    expect(s.times.e1).toEqual({ startedAt: 1000, endedAt: 3000 });
  });

  test("a thought ends at turn_end", () => {
    const s = run([
      chunk("thought", "a", "t"),
      { type: "turn_end", sessionId: S, stopReason: "end_turn" },
    ]);
    expect(s.times.e1).toEqual({ startedAt: 1000, endedAt: 2000 });
  });

  test("an agent message is stamped when it starts, and later chunks leave it", () => {
    const s = run([chunk("agent", "a", "m1"), chunk("agent", "b", "m1")]);
    expect(s.times.e1?.startedAt).toBe(1000);
  });

  test("a user prompt is the turn start", () => {
    const s = run([{ type: "user_prompt", sessionId: S, text: "hi" }]);
    expect(s.times.e1?.startedAt).toBe(1000);
  });

  test("a queued prompt takes the time of the prompt that replaces it", () => {
    const s = run([
      { type: "prompt_queued", text: "hi" },
      { type: "user_prompt", sessionId: S, text: "hi", queuedSeq: 1 },
    ]);
    expect(s.times.e1?.startedAt).toBe(2000);
  });

  test("a permission starts at its request", () => {
    const s = run([
      {
        type: "permission_request",
        sessionId: S,
        toolCallId: "p",
        title: "rm",
        content: [],
        options: [],
        isPlanApproval: false,
      },
    ]);
    expect(s.times["permission:p"]).toEqual({ startedAt: 1000 });
  });

  test("a question starts at its request", () => {
    const s = run([
      { type: "question", sessionId: S, toolCallId: "q", message: "Which?", questions: [] },
    ]);
    expect(s.times["question:q"]).toEqual({ startedAt: 1000 });
  });

  test("items are unchanged: no timing fields on items", () => {
    const s = run([{ type: "user_prompt", sessionId: S, text: "hi" }]);
    expect(s.items).toEqual([{ kind: "user", key: "e1", text: "hi" }]);
  });

  test("session_reset clears times", () => {
    const s = run([
      { type: "user_prompt", sessionId: S, text: "hi" },
      { type: "session_reset", sessionId: S, reason: "restart" },
    ]);
    expect(s.times).toEqual({});
  });

  test("a second thought (new messageId) ends the first", () => {
    const s = run([chunk("thought", "a", "t1"), chunk("thought", "b", "t2")]);
    expect(s.times.e1).toEqual({ startedAt: 1000, endedAt: 2000 });
    expect(s.times.e2).toEqual({ startedAt: 2000 });
  });

  test("a failure ends an open thought", () => {
    const s = run([
      chunk("thought", "a", "t"),
      {
        type: "failure",
        sessionId: S,
        kind: "turn_failed",
        message: "boom",
        recovery: "none",
      },
    ]);
    expect(s.times.e1).toEqual({ startedAt: 1000, endedAt: 2000 });
  });

  test("a user message chunk starts at its first chunk", () => {
    const s = run([chunk("user", "hi", "u"), chunk("user", " there", "u")]);
    expect(s.times.e1).toEqual({ startedAt: 1000 });
  });
});
