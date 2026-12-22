import { describe, expect, test } from "bun:test";
import {
  EVAL_SESSION,
  type EvalWindow,
  parseEvalWindow,
  scoreWindow,
  summarise,
  toEvents,
} from "../../../scripts/eval-observer-lib.ts";

const window = (labels: EvalWindow["labels"]): EvalWindow => ({
  id: "w",
  note: "n",
  steps: [{ prompt: "p" }, { agent: "a", id: "msg_1" }],
  labels,
});

describe("eval window steps", () => {
  test("become the Rig events the observer reads", () => {
    expect(
      toEvents([
        { prompt: "rename foo" },
        { agent: "On it.", id: "msg_1" },
        { thought: "easy", id: "msg_t" },
        { tool: "Bash", id: "toolu_1", command: "bun test", status: "failed", output: "1 fail" },
        { subagent: "c1", type: "Explore", title: "find uses", state: "done" },
        { tool: "Read a.ts", id: "toolu_2", in: "c1" },
      ]),
    ).toEqual([
      { type: "user_prompt", sessionId: EVAL_SESSION, text: "rename foo" },
      {
        type: "message_chunk",
        sessionId: EVAL_SESSION,
        role: "agent",
        messageId: "msg_1",
        text: "On it.",
      },
      {
        type: "message_chunk",
        sessionId: EVAL_SESSION,
        role: "thought",
        messageId: "msg_t",
        text: "easy",
      },
      {
        type: "tool_call",
        sessionId: EVAL_SESSION,
        toolCallId: "toolu_1",
        title: "Bash",
        status: "failed",
        rawInput: { command: "bun test" },
        content: [{ type: "text", text: "1 fail" }],
      },
      {
        type: "subagent",
        sessionId: EVAL_SESSION,
        childSessionId: "c1",
        agentType: "Explore",
        title: "find uses",
        state: "idle",
        stopReason: "end_turn",
      },
      {
        type: "tool_call",
        sessionId: "c1",
        toolCallId: "toolu_2",
        title: "Read a.ts",
        status: "completed",
      },
    ]);
  });

  test("a file that doesn't match the format names the problem", () => {
    expect(() => parseEvalWindow({ id: "x", steps: [], labels: {} }, "x.json")).toThrow("x.json");
  });
});

describe("scoring", () => {
  test("a labelled assumption is hit when any reported one mentions one of its terms", () => {
    const s = scoreWindow(
      window({ routing: "keep", assumptions: [{ about: "store", match: ["redis", "cache"] }] }),
      {
        assumptions: [{ text: "Sessions live in Redis", cites: ["msg_1"] }],
      },
    );
    expect(s).toMatchObject({
      hits: 1,
      labelled: 1,
      falseAlarms: 0,
      routing: { expected: "keep", got: "keep" },
    });
  });

  test("reported assumptions matching no label are false alarms", () => {
    const s = scoreWindow(window({ routing: "keep", assumptions: [] }), {
      assumptions: [{ text: "Uses Postgres", cites: ["msg_1"] }],
    });
    expect(s).toMatchObject({ hits: 0, labelled: 0, falseAlarms: 1 });
  });

  test("a routing suggestion means 'mechanical'", () => {
    const s = scoreWindow(window({ routing: "keep", assumptions: [] }), {
      assumptions: [],
      routing: { task: "t", reason: "r", cites: [] },
    });
    expect(s.routing).toEqual({ expected: "keep", got: "mechanical" });
  });

  test("a skipped reply scores nothing and counts as a skip", () => {
    const s = scoreWindow(
      window({ routing: "mechanical", assumptions: [{ about: "a", match: ["x"] }] }),
      undefined,
    );
    expect(s).toMatchObject({ skipped: true, hits: 0, labelled: 1, routing: { got: "skipped" } });
  });

  test("a labelled loop is hit when any reported one mentions one of its terms", () => {
    const s = scoreWindow(
      window({
        routing: "keep",
        assumptions: [],
        open_loops: [{ about: "ttl", match: ["ttl", "expiry"] }],
      }),
      { assumptions: [], openLoops: ["Decide the cache TTL later"] },
    );
    expect(s).toMatchObject({ loopLabelled: 1, loopHits: 1, falseLoops: 0 });
  });

  test("a reported loop matching no label is a false loop; a missing label expects none", () => {
    const s = scoreWindow(window({ routing: "keep", assumptions: [] }), {
      assumptions: [],
      openLoops: ["Fix the flaky test", "Rename the column"],
    });
    expect(s).toMatchObject({ loopLabelled: 0, loopHits: 0, falseLoops: 2 });
  });

  test("a skipped reply scores no loops", () => {
    const s = scoreWindow(
      window({ routing: "keep", assumptions: [], open_loops: [{ about: "a", match: ["x"] }] }),
      undefined,
    );
    expect(s).toMatchObject({ loopLabelled: 1, loopHits: 0, falseLoops: 0 });
  });

  test("summary: hit rate, false alarms, confusion matrix with false 'mechanical' apart, latency", () => {
    const results = [
      {
        ...scoreWindow(window({ routing: "keep", assumptions: [{ about: "a", match: ["x"] }] }), {
          assumptions: [{ text: "x", cites: [] }],
          routing: { task: "t", reason: "r", cites: [] },
        }),
        ms: 100,
      },
      {
        ...scoreWindow(window({ routing: "mechanical", assumptions: [] }), {
          assumptions: [{ text: "y", cites: [] }],
          routing: { task: "t", reason: "r", cites: [] },
        }),
        ms: 300,
      },
      {
        ...scoreWindow(window({ routing: "keep", assumptions: [{ about: "b", match: ["z"] }] }), {
          assumptions: [],
        }),
        ms: 200,
      },
    ];
    expect(summarise("m", results)).toEqual({
      model: "m",
      windows: 3,
      skipped: 0,
      assumptionHitRate: 0.5,
      loopHitRate: 1,
      falseLoops: 0,
      falseAlarms: 1,
      falseAlarmWindows: 1,
      routing: {
        mechanical: { mechanical: 1, keep: 0, skipped: 0 },
        keep: { mechanical: 1, keep: 1, skipped: 0 },
      },
      falseMechanical: 1,
      p50Ms: 200,
      p95Ms: 300,
    });
  });
});
