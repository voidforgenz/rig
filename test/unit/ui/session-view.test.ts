import { describe, expect, test } from "bun:test";
import { createEventLog } from "../../../src/state/event-log.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { createSessionView } from "../../../src/ui/session-view.ts";
import { translateFixture } from "../../support/fixtures.ts";

/** A manual frame clock: scheduled flushes run only when the test says so. */
function manualFrames() {
  const queued: Array<() => void> = [];
  return {
    schedule: (run: () => void) => void queued.push(run),
    pending: () => queued.length,
    tick() {
      for (const run of queued.splice(0)) run();
    },
  };
}

const chunk = (text: string): RigEventBody => ({
  type: "message_chunk",
  sessionId: "m",
  role: "agent",
  messageId: "msg_1",
  text,
});

describe("session view", () => {
  test("a burst of events is applied in one flush per frame", () => {
    const log = createEventLog();
    const frames = manualFrames();
    const view = createSessionView(log, { sessionId: "m", schedule: frames.schedule });

    for (const text of ["a", "b", "c"]) log.append(chunk(text));
    expect(frames.pending()).toBe(1);
    expect(view.transcript().items).toEqual([]);

    frames.tick();
    expect(view.transcript().items).toMatchObject([{ kind: "agent", text: "abc" }]);
    expect(view.renders()).toBe(1);
  });

  test("an inactive view keeps reducing but never pushes a render", () => {
    const log = createEventLog();
    const frames = manualFrames();
    const view = createSessionView(log, {
      sessionId: "m",
      schedule: frames.schedule,
      active: false,
    });
    log.append(chunk("hidden"));
    frames.tick();
    expect(frames.pending()).toBe(0);
    expect(view.renders()).toBe(0);
    expect(view.transcript().items).toEqual([]);

    view.setActive(true);
    expect(view.renders()).toBe(1);
    expect(view.transcript().items).toMatchObject([{ text: "hidden" }]);
  });

  test("learns the main session id from session_ready and refolds earlier events", () => {
    const log = createEventLog();
    const frames = manualFrames();
    const view = createSessionView(log, { schedule: frames.schedule });
    log.append({ type: "usage", sessionId: "s1", used: 10, size: 100 });
    log.append({ type: "session_ready", sessionId: "s1", configOptions: [] });
    frames.tick();
    expect(view.context().percent).toBe(10);
    expect(view.info().sessionId).toBe("s1");
  });

  test("observer results fill the observer and assumptions slices", () => {
    const log = createEventLog();
    const frames = manualFrames();
    const view = createSessionView(log, { sessionId: "m", schedule: frames.schedule });
    log.append(chunk("Assumption: tests run with bun"));
    log.append({
      type: "observer_result",
      sessionId: "m",
      model: "qwen3:4b",
      overview: "Writing tests.",
      assumptions: [{ text: "CI is GitHub Actions", cites: ["msg_1"] }],
      summaries: {},
    });
    frames.tick();
    expect(view.observer()).toMatchObject({ overview: "Writing tests.", status: "online" });
    expect(view.assumptions().items.map((a) => a.text)).toEqual([
      "CI is GitHub Actions",
      "tests run with bun",
    ]);
  });

  test("failures before any session still reach the transcript", () => {
    const log = createEventLog();
    const frames = manualFrames();
    const view = createSessionView(log, { schedule: frames.schedule });
    log.append({ type: "failure", kind: "start_failed", message: "nope", recovery: "retry" });
    frames.tick();
    expect(view.transcript().items).toMatchObject([{ kind: "failure", message: "nope" }]);
  });

  test("a recorded subagent session fills transcript, agents and waiting", () => {
    const log = createEventLog();
    const frames = manualFrames();
    const view = createSessionView(log, { schedule: frames.schedule });
    log.appendAll(translateFixture("subagents"));
    frames.tick();
    expect(view.subagents().order.length).toBeGreaterThan(0);
    expect(view.transcript().items.length).toBeGreaterThan(0);
    expect(view.waiting().requests).toEqual([]);
  });

  test("dispose stops listening", () => {
    const log = createEventLog();
    const frames = manualFrames();
    const view = createSessionView(log, { sessionId: "m", schedule: frames.schedule });
    view.dispose();
    log.append(chunk("late"));
    expect(frames.pending()).toBe(0);
  });
});
