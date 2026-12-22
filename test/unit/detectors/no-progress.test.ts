import { describe, expect, test } from "bun:test";
import { createNoProgressWatchdog } from "../../../src/detectors/no-progress.ts";
import { createEventLog } from "../../../src/state/event-log.ts";
import type { RigEventBody } from "../../../src/state/events.ts";

const SID = "s";
const LIMITS = { firstOutputMs: 300_000, stallMs: 120_000, toolMs: 900_000 };

function setup() {
  let timer: { run: () => void; ms: number } | undefined;
  const stalls: number[] = [];
  const log = createEventLog();
  createNoProgressWatchdog({
    log,
    limits: LIMITS,
    onStall: (ms) => stalls.push(ms),
    timers: {
      set: (run, ms) => {
        timer = { run, ms };
        return timer;
      },
      clear: (handle) => {
        if (handle === timer) timer = undefined;
      },
    },
  });
  return {
    log,
    stalls,
    armed: () => timer?.ms,
    fire: () => timer?.run(),
  };
}

const prompt: RigEventBody = { type: "user_prompt", sessionId: SID, text: "hi" };
const chunk: RigEventBody = { type: "message_chunk", sessionId: SID, role: "agent", text: "x" };
const thought: RigEventBody = { type: "message_chunk", sessionId: SID, role: "thought", text: "x" };
const end: RigEventBody = { type: "turn_end", sessionId: SID, stopReason: "end_turn" };
const tool = (id: string): RigEventBody => ({
  type: "tool_call",
  sessionId: SID,
  toolCallId: id,
  status: "pending",
});
const toolDone = (id: string, status: "completed" | "failed" = "completed"): RigEventBody => ({
  type: "tool_call_update",
  sessionId: SID,
  toolCallId: id,
  status,
});
const ask: RigEventBody = {
  type: "permission_request",
  sessionId: SID,
  toolCallId: "t1",
  title: "x",
  content: [],
  options: [],
  isPlanApproval: false,
};

describe("no-progress watchdog", () => {
  test("idle: nothing is armed", () => {
    expect(setup().armed()).toBeUndefined();
  });

  test("a prompt gets the long first-output limit (model load + prefill)", () => {
    const w = setup();
    w.log.append(prompt);
    expect(w.armed()).toBe(LIMITS.firstOutputMs);
  });

  test("output, including thinking, switches to the stall limit and restarts it", () => {
    const w = setup();
    w.log.append(prompt);
    w.log.append(thought);
    expect(w.armed()).toBe(LIMITS.stallMs);
    w.log.append(chunk);
    expect(w.armed()).toBe(LIMITS.stallMs);
  });

  test("usage updates are not progress: the clock keeps running", () => {
    const w = setup();
    w.log.append(prompt);
    w.log.append({ type: "usage", sessionId: SID, used: 1, size: 2 });
    expect(w.armed()).toBe(LIMITS.firstOutputMs);
  });

  test("reports the limit that ran out", () => {
    const w = setup();
    w.log.append(prompt);
    w.log.append(chunk);
    w.fire();
    expect(w.stalls).toEqual([LIMITS.stallMs]);
  });

  test("the turn ending disarms it; the next turn starts from first output again", () => {
    const w = setup();
    w.log.append(prompt);
    w.log.append(chunk);
    w.log.append(end);
    expect(w.armed()).toBeUndefined();
    w.log.append(prompt);
    expect(w.armed()).toBe(LIMITS.firstOutputMs);
  });

  test("a queued second prompt stays armed after the first turn ends", () => {
    const w = setup();
    w.log.append(prompt);
    w.log.append(prompt);
    w.log.append({ ...end, type: "prompt_end" });
    expect(w.armed()).toBe(LIMITS.firstOutputMs);
    w.log.append(end);
    expect(w.armed()).toBeUndefined();
  });

  test("an open tool uses the tool limit until every tool has finished", () => {
    const w = setup();
    w.log.append(prompt);
    w.log.append(tool("a"));
    w.log.append(tool("b"));
    expect(w.armed()).toBe(LIMITS.toolMs);
    w.log.append(toolDone("a"));
    expect(w.armed()).toBe(LIMITS.toolMs);
    w.log.append(toolDone("b", "failed"));
    expect(w.armed()).toBe(LIMITS.stallMs);
  });

  test("waiting on the user never counts, however long it takes", () => {
    const w = setup();
    w.log.append(prompt);
    w.log.append(ask);
    expect(w.armed()).toBeUndefined();
    w.log.append({ type: "permission_outcome", sessionId: SID, toolCallId: "t1", optionId: "y" });
    expect(w.armed()).toBe(LIMITS.stallMs);
  });

  test("a question waits the same way", () => {
    const w = setup();
    w.log.append(prompt);
    w.log.append({
      type: "question",
      sessionId: SID,
      toolCallId: "q",
      message: "?",
      questions: [],
    });
    expect(w.armed()).toBeUndefined();
    w.log.append({ type: "question_answer", sessionId: SID, toolCallId: "q", action: "accept" });
    expect(w.armed()).toBe(LIMITS.stallMs);
  });

  test("a failure clears everything, so its own failure row can't re-arm it", () => {
    const w = setup();
    w.log.append(prompt);
    w.log.append(tool("a"));
    w.log.append({ type: "failure", kind: "turn_failed", message: "x", recovery: "none" });
    expect(w.armed()).toBeUndefined();
    w.log.append(prompt);
    expect(w.armed()).toBe(LIMITS.firstOutputMs);
  });

  test("resume replay outside a turn never arms it or leaves tools open", () => {
    const w = setup();
    w.log.append(tool("old"));
    w.log.append(chunk);
    expect(w.armed()).toBeUndefined();
    w.log.append(prompt);
    expect(w.armed()).toBe(LIMITS.firstOutputMs);
  });
});

describe("no-progress watchdog: overlapping prompts", () => {
  const over: RigEventBody = { type: "prompt_end", sessionId: SID, stopReason: "end_turn" };
  const failed: RigEventBody = {
    type: "failure",
    sessionId: SID,
    kind: "turn_failed",
    message: "limit",
    recovery: "none",
    turnGoesOn: true,
  };

  for (const [name, first] of [
    ["ends", over],
    ["fails", failed],
  ] as const) {
    test(`it stays armed after one of two prompts ${name}, and stops with the last`, () => {
      const w = setup();
      w.log.append(prompt);
      w.log.append(prompt);
      w.log.append(first);
      expect(w.armed()).toBeDefined();
      w.log.append(end);
      expect(w.armed()).toBeUndefined();
    });
  }
});
