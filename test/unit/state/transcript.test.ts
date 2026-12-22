import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import { handoffPrompt } from "../../../src/state/handoff.ts";
import {
  initialTranscript,
  reduceTranscript,
  type TranscriptState,
} from "../../../src/state/transcript.ts";
import { stamp } from "../../support/events.ts";
import { translateFixture } from "../../support/fixtures.ts";

const S = "main";

function run(bodies: RigEventBody[], sessionId = S): TranscriptState {
  return stamp(bodies).reduce(reduceTranscript, initialTranscript(sessionId));
}

const chunk = (
  role: "agent" | "thought" | "user",
  text: string,
  messageId?: string,
  sessionId = S,
) =>
  ({
    type: "message_chunk",
    sessionId,
    role,
    text,
    ...(messageId ? { messageId } : {}),
  }) as RigEventBody;

describe("transcript reducer: images on prompts", () => {
  const img = { id: "i1", name: "shot.png", mimeType: "image/png", width: 4, height: 3 };

  test("a sent prompt keeps its image refs", () => {
    const state = run([{ type: "user_prompt", sessionId: S, text: "look", images: [img] }]);
    expect(state.items).toEqual([{ kind: "user", key: "e1", text: "look", images: [img] }]);
  });

  test("a queued prompt keeps them, and so does the prompt that replaces it", () => {
    const queued = run([{ type: "prompt_queued", text: "", images: [img] }]);
    expect(queued.items[0]).toMatchObject({ kind: "user", queued: true, images: [img] });
    const sent = run([
      { type: "prompt_queued", text: "", images: [img] },
      { type: "user_prompt", sessionId: S, text: "", queuedSeq: 1, images: [img] },
    ]);
    expect(sent.items).toEqual([{ kind: "user", key: "e1", text: "", images: [img] }]);
  });

  test("a replayed image and its text join one user row", () => {
    const state = run([
      { type: "message_image", sessionId: S, messageId: "m1", image: img },
      chunk("user", "what is this", "m1"),
    ]);
    expect(state.items).toEqual([
      { kind: "user", key: "e1", messageId: "m1", text: "what is this", images: [img] },
    ]);
  });

  test("a replayed image after its text joins the same row", () => {
    const two = { ...img, id: "i2" };
    const state = run([
      chunk("user", "look", "m1"),
      { type: "message_image", sessionId: S, messageId: "m1", image: img },
      { type: "message_image", sessionId: S, messageId: "m1", image: two },
    ]);
    expect(state.items).toEqual([
      { kind: "user", key: "e1", messageId: "m1", text: "look", images: [img, two] },
    ]);
  });

  test("a replayed image of another message starts a new row", () => {
    const state = run([
      chunk("user", "first", "m1"),
      { type: "message_image", sessionId: S, messageId: "m2", image: img },
    ]);
    expect(state.items.map((i) => i.key)).toEqual(["e1", "e2"]);
  });

  test("a prompt without images has no images field", () => {
    const state = run([{ type: "user_prompt", sessionId: S, text: "hi" }]);
    expect("images" in (state.items[0] ?? {})).toBe(false);
  });
});

describe("transcript reducer: restored Rig events", () => {
  const tool = (toolCallId: string): RigEventBody => ({
    type: "tool_call",
    sessionId: S,
    toolCallId,
    title: "Bash",
    status: "completed",
  });
  const permission = (toolCallId: string, isPlanApproval = false) => ({
    type: "permission_request" as const,
    sessionId: S,
    toolCallId,
    title: isPlanApproval ? "Approve Plan" : "rm -rf dist",
    content: [],
    options: [
      { optionId: "allow", name: "Allow", kind: "allow_once" as const },
      { optionId: "reject", name: "Reject", kind: "reject_once" as const },
    ],
    isPlanApproval,
    at: 1,
  });
  const restored = (items: unknown[], orphans: unknown[] = [], skipped = 0): RigEventBody => ({
    type: "restored",
    sessionId: S,
    items: items as never,
    orphans: orphans as never,
    skipped,
  });
  const kinds = (state: TranscriptState) => state.items.map((i) => i.key);

  test("a restored permission sits right after its tool row, with its outcome", () => {
    const state = run([
      tool("t1"),
      chunk("agent", "done", "m1"),
      restored([
        {
          kind: "permission",
          anchor: "t1",
          request: permission("t1"),
          answered: true,
          optionId: "reject",
        },
      ]),
    ]);
    expect(kinds(state)).toEqual(["tool:t1", "permission:t1", "e2"]);
    expect(state.index).toEqual({ "tool:t1": 0, "permission:t1": 1, e2: 2 });
    expect(state.items[1]).toMatchObject({
      kind: "permission",
      outcome: { optionId: "reject", label: "Reject", allowed: false },
    });
  });

  test("several restored rows for one anchor keep their saved order", () => {
    const state = run([
      tool("agent"),
      tool("t2"),
      restored([
        {
          kind: "permission",
          anchor: "agent",
          request: permission("c1"),
          answered: true,
          optionId: "allow",
        },
        {
          kind: "permission",
          anchor: "agent",
          request: permission("c2"),
          answered: true,
          optionId: "allow",
        },
      ]),
    ]);
    expect(kinds(state)).toEqual(["tool:agent", "permission:c1", "permission:c2", "tool:t2"]);
  });

  test("an unanswered request says so instead of waiting", () => {
    const state = run([
      tool("t1"),
      tool("q1"),
      restored([
        { kind: "permission", anchor: "t1", request: permission("t1"), answered: false },
        {
          kind: "question",
          anchor: "q1",
          request: {
            type: "question",
            sessionId: S,
            toolCallId: "q1",
            message: "Which?",
            questions: [],
            at: 1,
          },
        },
      ]),
    ]);
    expect(state.items[1]).toMatchObject({
      outcome: { label: "no answer recorded", allowed: false },
    });
    expect(state.items[3]).toMatchObject({ kind: "question", answer: "unanswered" });
  });

  test("a cancelled answer restores as Cancelled; a question keeps its action", () => {
    const state = run([
      tool("t1"),
      tool("q1"),
      restored([
        { kind: "permission", anchor: "t1", request: permission("t1"), answered: true },
        {
          kind: "question",
          anchor: "q1",
          request: {
            type: "question",
            sessionId: S,
            toolCallId: "q1",
            message: "Which?",
            questions: [],
            at: 1,
          },
          action: "decline",
        },
      ]),
    ]);
    expect(state.items[1]).toMatchObject({ outcome: { label: "Cancelled", allowed: false } });
    expect(state.items[3]).toMatchObject({ answer: "decline" });
  });

  test("orphans and skipped lines become one row at the end", () => {
    const orphan = {
      kind: "permission",
      request: permission("gone"),
      answered: true,
      optionId: "allow",
    };
    const state = run([tool("t1"), restored([], [orphan], 2)]);
    expect(state.items.at(-1)).toEqual({
      kind: "orphans",
      key: "e2",
      orphans: [orphan],
      skipped: 2,
    } as never);
  });

  test("no orphan row when everything matched", () => {
    const state = run([
      tool("t1"),
      restored([{ kind: "permission", anchor: "t1", request: permission("t1"), answered: false }]),
    ]);
    expect(state.items.some((i) => i.kind === "orphans")).toBe(false);
  });

  test("an anchor missing from this transcript makes the item an orphan, not a lost row", () => {
    const item = { kind: "permission", anchor: "nope", request: permission("x"), answered: false };
    const state = run([tool("t1"), restored([item])]);
    expect(state.items.at(-1)).toMatchObject({ kind: "orphans", orphans: [item] });
  });

  test("a request already shown live is not duplicated", () => {
    const state = run([
      tool("t1"),
      permission("t1"),
      restored([{ kind: "permission", anchor: "t1", request: permission("t1"), answered: true }]),
    ]);
    expect(kinds(state)).toEqual(["tool:t1", "permission:t1"]);
  });
});

describe("transcript reducer: request bodies", () => {
  test("a permission row keeps its content (the plan text for plan approval)", () => {
    const state = run([
      {
        type: "permission_request",
        sessionId: S,
        toolCallId: "p1",
        title: "Approve Plan",
        content: [{ type: "text", text: "# Plan\n1. do it" }],
        options: [],
        isPlanApproval: true,
      },
    ]);
    const item = state.items[0];
    expect(item?.kind === "permission" && item.content).toEqual([
      { type: "text", text: "# Plan\n1. do it" },
    ]);
  });

  test("a question row keeps its questions", () => {
    const questions = [
      {
        fieldId: "question_0",
        header: "DB",
        text: "Which?",
        multiSelect: false,
        choices: [{ value: "pg", label: "pg" }],
      },
    ];
    const state = run([
      { type: "question", sessionId: S, toolCallId: "q1", message: "Which?", questions },
    ]);
    const item = state.items[0];
    expect(item?.kind === "question" && item.questions).toEqual(questions);
  });
});

describe("transcript reducer: queued prompts", () => {
  test("show before the session exists, then become the sent prompt in place", () => {
    // seq 1 and 2 are queued; the session starts; seq 4 is the sent first prompt
    const queued = stamp([
      { type: "prompt_queued", text: "one" },
      { type: "prompt_queued", text: "two" },
    ]).reduce(reduceTranscript, initialTranscript(""));
    expect(queued.items).toEqual([
      { kind: "user", key: "e1", text: "one", queued: true },
      { kind: "user", key: "e2", text: "two", queued: true },
    ]);

    const state = run([
      { type: "prompt_queued", text: "one" },
      { type: "prompt_queued", text: "two" },
      { type: "session_ready", sessionId: S, configOptions: [] },
      { type: "user_prompt", sessionId: S, text: "one", queuedSeq: 1 },
      { type: "user_prompt", sessionId: S, text: "two", queuedSeq: 2 },
      { type: "user_prompt", sessionId: S, text: "three" },
    ]);
    expect(state.items).toEqual([
      { kind: "user", key: "e1", text: "one" },
      { kind: "user", key: "e2", text: "two" },
      { kind: "user", key: "e6", text: "three", midTurn: true },
    ]);
  });
});

describe("transcript reducer", () => {
  test("chunks with the same message id merge; a new id starts a new item", () => {
    const state = run([
      chunk("agent", "Hel", "m1"),
      chunk("agent", "lo", "m1"),
      chunk("agent", "Next", "m2"),
    ]);
    expect(state.items.map((i) => [i.kind, "text" in i ? i.text : ""])).toEqual([
      ["agent", "Hello"],
      ["agent", "Next"],
    ]);
  });

  test("a thought between agent chunks splits them", () => {
    const state = run([
      chunk("agent", "a", "m1"),
      chunk("thought", "t", "m1"),
      chunk("agent", "b", "m1"),
    ]);
    expect(state.items.map((i) => i.kind)).toEqual(["agent", "thought", "agent"]);
    expect(new Set(state.items.map((i) => i.key)).size).toBe(3);
  });

  test("chunks without message ids merge with the previous same-role item", () => {
    const state = run([chunk("agent", "a"), chunk("agent", "b")]);
    expect(state.items).toHaveLength(1);
  });

  test("user prompt and replayed user chunks are user items", () => {
    const state = run([
      { type: "user_prompt", sessionId: S, text: "do it" },
      chunk("user", "old", "u1"),
    ]);
    expect(state.items.map((i) => [i.kind, "text" in i ? i.text : ""])).toEqual([
      ["user", "do it"],
      ["user", "old"],
    ]);
  });

  test("tool call is updated in place by toolCallId", () => {
    const state = run([
      {
        type: "tool_call",
        sessionId: S,
        toolCallId: "t1",
        title: "Bash",
        status: "pending",
        toolName: "Bash",
      },
      chunk("agent", "meanwhile", "m1"),
      {
        type: "tool_call_update",
        sessionId: S,
        toolCallId: "t1",
        status: "completed",
        content: [{ type: "text", text: "ok" }],
        rawOutput: "ok",
      },
    ]);
    expect(state.items[0]).toMatchObject({
      kind: "tool",
      key: "tool:t1",
      toolCallId: "t1",
      title: "Bash",
      toolName: "Bash",
      status: "completed",
      content: [{ type: "text", text: "ok" }],
      rawOutput: "ok",
    });
    expect(state.items).toHaveLength(2);
  });

  test("an update for an unseen tool call creates the row", () => {
    const state = run([
      { type: "tool_call_update", sessionId: S, toolCallId: "t9", status: "failed" },
    ]);
    expect(state.items[0]).toMatchObject({
      kind: "tool",
      toolCallId: "t9",
      title: "Tool call",
      status: "failed",
    });
  });

  test("a repeated tool_call merges instead of duplicating", () => {
    const state = run([
      { type: "tool_call", sessionId: S, toolCallId: "t1", title: "Read" },
      {
        type: "tool_call",
        sessionId: S,
        toolCallId: "t1",
        title: "Read a.ts",
        status: "in_progress",
      },
    ]);
    expect(state.items).toHaveLength(1);
    expect(state.items[0]).toMatchObject({ title: "Read a.ts", status: "in_progress" });
  });

  test("permission record shows waiting then the chosen option", () => {
    const request: RigEventBody = {
      type: "permission_request",
      sessionId: S,
      toolCallId: "t1",
      title: "rm -rf build",
      content: [],
      options: [
        { optionId: "allow-once", name: "Yes", kind: "allow_once" },
        { optionId: "reject", name: "No", kind: "reject_once" },
      ],
      isPlanApproval: false,
    };
    const waiting = run([request]);
    expect(waiting.items[0]).toMatchObject({ kind: "permission", title: "rm -rf build" });
    expect(waiting.items[0]).not.toHaveProperty("outcome");
    const done = run([
      request,
      { type: "permission_outcome", sessionId: S, toolCallId: "t1", optionId: "reject" },
    ]);
    expect(done.items[0]).toMatchObject({
      outcome: { optionId: "reject", label: "No", allowed: false },
    });
    const cancelled = run([
      request,
      { type: "permission_outcome", sessionId: S, toolCallId: "t1" },
    ]);
    expect(cancelled.items[0]).toMatchObject({ outcome: { label: "Cancelled", allowed: false } });
  });

  test("permission record keeps the tool name for the window title", () => {
    const state = run([
      {
        type: "permission_request",
        sessionId: S,
        toolCallId: "t2",
        title: "pnpm test",
        toolName: "Bash",
        content: [],
        options: [],
        isPlanApproval: false,
      },
    ]);
    expect(state.items[0]).toMatchObject({ kind: "permission", toolName: "Bash" });
  });

  test("question record and answer", () => {
    const state = run([
      { type: "question", sessionId: S, toolCallId: "q1", message: "Rename?", questions: [] },
      { type: "question_answer", sessionId: S, toolCallId: "q1", action: "accept" },
    ]);
    expect(state.items[0]).toMatchObject({
      kind: "question",
      message: "Rename?",
      answer: "accept",
    });
  });

  test("compaction, turn end and unrecognised become rows", () => {
    const state = run([
      { type: "compaction", sessionId: S, toolCallId: "c", preTokens: 10, postTokens: 2 },
      { type: "turn_end", sessionId: S, stopReason: "cancelled" },
      {
        type: "unrecognised",
        sessionId: S,
        source: "session/update:plan",
        reason: "unknown update kind",
        raw: {},
      },
    ]);
    expect(state.items.map((i) => i.kind)).toEqual(["compaction", "turn_end", "unrecognised"]);
  });

  test("unrecognised traffic without a session still shows", () => {
    const state = run([
      { type: "unrecognised", source: "_x", reason: "unknown notification", raw: {} },
    ]);
    expect(state.items).toHaveLength(1);
  });

  test("events for other sessions and non-transcript events are ignored, state is reused", () => {
    const before = run([chunk("agent", "a", "m1")]);
    const [other, usage] = stamp(
      [chunk("agent", "child", "m9", "child"), { type: "usage", sessionId: S, used: 1, size: 2 }],
      10,
    );
    expect(reduceTranscript(before, other as never)).toBe(before);
    expect(reduceTranscript(before, usage as never)).toBe(before);
  });

  test("does not mutate the previous state", () => {
    const before = run([chunk("agent", "a", "m1")]);
    const snapshot = JSON.stringify(before);
    stamp([chunk("agent", "b", "m1")], 5).reduce(reduceTranscript, before);
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  test("a config notice shows even before a session exists", () => {
    const state = run([{ type: "notice", message: "config.toml line 2: bad" }]);
    expect(state.items).toEqual([
      { kind: "notice", key: "e1", message: "config.toml line 2: bad" },
    ]);
  });

  test("subagents fixture: the parent transcript excludes child tool calls", () => {
    const events = stamp(translateFixture("subagents"));
    const parent = events.reduce(
      reduceTranscript,
      initialTranscript("aded52b9-5696-44b3-bb41-a60ef0953493"),
    );
    expect(parent.items.filter((i) => i.kind === "tool")).toHaveLength(0);
    expect(parent.items.filter((i) => i.kind === "agent")).toHaveLength(1);
  });
});

describe("transcript reducer: handoff drafting turns", () => {
  const handoff = handoffPrompt([]);
  const kinds = (s: TranscriptState) => s.items.map((i) => i.kind);

  test("a handoff prompt turn leaves no user or agent rows", () => {
    const state = run([
      { type: "user_prompt", sessionId: S, text: handoff },
      chunk("thought", "hmm", "m1"),
      chunk("agent", "Starter prompt", "m1"),
      { type: "turn_end", sessionId: S, stopReason: "end_turn" },
      { type: "user_prompt", sessionId: S, text: "next" },
      chunk("agent", "ok", "m2"),
    ]);
    expect(kinds(state)).toEqual(["user", "agent"]);
  });

  test("a cancelled hidden turn leaves no turn-ended row; the next turn's end shows", () => {
    const state = run([
      { type: "user_prompt", sessionId: S, text: "go" },
      { type: "turn_end", sessionId: S, stopReason: "end_turn" },
      { type: "user_prompt", sessionId: S, text: handoff },
      chunk("agent", "Half a dra", "m1"),
      { type: "turn_end", sessionId: S, stopReason: "cancelled" },
      { type: "user_prompt", sessionId: S, text: "next" },
      { type: "turn_end", sessionId: S, stopReason: "end_turn" },
    ]);
    expect(state.items.map((i) => (i.kind === "turn_end" ? i.stopReason : i.kind))).toEqual([
      "user",
      "end_turn",
      "user",
      "end_turn",
    ]);
    expect(state.hiding).toBe(false);
  });

  test("a replayed handoff user message hides its reply until the next user message", () => {
    const state = run([
      chunk("user", handoff, "u1"),
      chunk("agent", "Starter prompt", "a1"),
      chunk("user", "next", "u2"),
      chunk("agent", "ok", "a2"),
    ]);
    expect(state.items.map((i) => ("text" in i ? i.text : i.kind))).toEqual(["next", "ok"]);
  });

  test("a hidden turn that fails stops hiding: the failure and later agent text show", () => {
    const state = run([
      { type: "user_prompt", sessionId: S, text: handoff },
      chunk("agent", "Half a dra", "m1"),
      {
        type: "failure",
        sessionId: S,
        kind: "turn_failed",
        message: "boom",
        recovery: "none",
      },
      chunk("agent", "later", "m2"),
    ]);
    expect(kinds(state)).toEqual(["failure", "agent"]);
    expect(state.hiding).toBe(false);
  });

  test("a hidden turn's tool calls stay hidden, updates included; permissions still show", () => {
    const tool = (type: "tool_call" | "tool_call_update", status: "pending" | "completed") =>
      ({ type, sessionId: S, toolCallId: "t1", title: "Read", status }) as RigEventBody;
    const state = run([
      { type: "user_prompt", sessionId: S, text: handoff },
      tool("tool_call", "pending"),
      {
        type: "permission_request",
        sessionId: S,
        toolCallId: "t2",
        title: "Write",
        options: [],
        content: [],
        isPlanApproval: false,
      },
      { type: "turn_end", sessionId: S, stopReason: "end_turn" },
      tool("tool_call_update", "completed"),
    ]);
    expect(kinds(state)).toEqual(["permission"]);
  });

  test("a queued handoff prompt never shows a row", () => {
    const state = run([
      { type: "prompt_queued", text: handoff },
      { type: "user_prompt", sessionId: S, text: handoff, queuedSeq: 1 },
      chunk("agent", "Starter prompt", "a1"),
      { type: "turn_end", sessionId: S, stopReason: "end_turn" },
    ]);
    expect(kinds(state)).toEqual([]);
  });

  test("a handoff user message replayed in chunks stays hidden", () => {
    const state = run([
      chunk("user", handoff.slice(0, 120), "u1"),
      chunk("user", handoff.slice(120), "u1"),
      chunk("agent", "Starter prompt", "a1"),
      chunk("user", "next", "u2"),
    ]);
    expect(state.items.map((i) => ("text" in i ? i.text : i.kind))).toEqual(["next"]);
  });
});

describe("recap block", () => {
  test("becomes a recap row; other sessions' blocks are ignored", () => {
    const state = run([
      { type: "recap", sessionId: S, recap: "Where it stands.", loops: ["a", "b"] },
      { type: "recap", sessionId: "other", loops: ["x"] },
      { type: "recap", sessionId: S, loops: ["c"] },
    ]);
    expect(state.items).toMatchObject([
      { kind: "recap", recap: "Where it stands.", loops: ["a", "b"] },
      { kind: "recap", loops: ["c"] },
    ]);
    expect(state.items[1]).not.toHaveProperty("recap");
  });
});

describe("transcript reducer: prompts sent mid-turn", () => {
  const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: S, text });
  const end: RigEventBody = { type: "turn_end", sessionId: S, stopReason: "end_turn" };
  const midTurns = (state: TranscriptState) =>
    state.items.flatMap((i) => (i.kind === "user" ? [i.midTurn === true] : []));

  test("a prompt end draws nothing, and the one done row starts from the first prompt", () => {
    const state = run([
      prompt("work"),
      prompt("also"),
      { type: "prompt_end", sessionId: S, stopReason: "end_turn" },
      chunk("agent", "both done"),
      end,
      prompt("next"),
    ]);
    expect(state.items.map((i) => i.kind)).toEqual(["user", "user", "agent", "turn_end", "user"]);
    expect(state.items[3]).toMatchObject({ startKey: "e1" });
    expect(midTurns(state)).toEqual([false, true, false]);
  });

  test("a failure closes the turn unless another prompt is open", () => {
    const failure = (more: object): RigEventBody => ({
      type: "failure",
      sessionId: S,
      kind: "turn_failed",
      message: "limit",
      recovery: "none",
      ...more,
    });
    expect(midTurns(run([prompt("a"), failure({}), prompt("b")]))).toEqual([false, false]);
    expect(midTurns(run([prompt("a"), failure({ turnGoesOn: true }), prompt("b")]))).toEqual([
      false,
      true,
    ]);
  });
});
