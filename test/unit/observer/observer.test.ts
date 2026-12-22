import { describe, expect, test } from "bun:test";
import { createObserver } from "../../../src/observer/observer.ts";
import type { Timers } from "../../../src/platform/timers.ts";
import { RunnerError } from "../../../src/runner/client.ts";
import type { RunnerState } from "../../../src/runner/runner.ts";
import { createEventLog, type EventLog } from "../../../src/state/event-log.ts";
import type { EventOf, RigEventBody, RigEventType } from "../../../src/state/events.ts";
import { fakeRunner } from "../../support/fake-runner.ts";

/** Timers moved by hand: `advance(ms)` fires whatever is due. */
function manualTimers() {
  let now = 0;
  let next = 1;
  const due = new Map<number, { at: number; run: () => void }>();
  const timers: Timers = {
    set(run, ms) {
      const id = next++;
      due.set(id, { at: now + ms, run });
      return id;
    },
    clear(id) {
      due.delete(id as number);
    },
  };
  const advance = async (ms: number) => {
    now += ms;
    for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
      if (t.at <= now && due.has(id)) {
        due.delete(id);
        t.run();
      }
    }
    await settle();
  };
  return { timers, advance, pending: () => due.size };
}

const settle = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

const S = "main";
const GOOD = JSON.stringify({
  overview: "Reading auth.",
  assumptions: [{ text: "Redis holds sessions", cites: ["msg_1"] }],
  summaries: {},
  recap: "Reading auth.",
  open_loops: ["Fix the flaky login test"],
  routing_reason: "r",
  request_kind: "needs_judgement",
  mechanical_task: "",
});

const MODEL = "acme/Tiny-GGUF:Q4_K_M";

function setup(
  reply: (call: number) => Promise<string> = async () => GOOD,
  paused = () => false,
  state?: RunnerState,
) {
  const log = createEventLog();
  const clock = manualTimers();
  const calls: Array<{ model: string; user: string }> = [];
  const skips: string[] = [];
  const runner = fakeRunner({
    ...(state ? { state } : {}),
    reply: (r) => {
      calls.push({ model: r.model, user: r.user });
      return reply(calls.length);
    },
  });
  const observer = createObserver({
    log,
    runner,
    model: MODEL,
    timers: clock.timers,
    paused,
    onSkip: (reason) => skips.push(reason),
  });
  log.append({ type: "session_ready", sessionId: S, configOptions: [] });
  return { log, clock, calls, skips, observer, runner };
}

const agent = (id: string, text = "x"): RigEventBody => ({
  type: "message_chunk",
  sessionId: S,
  role: "agent",
  messageId: id,
  text,
});
const ofType = <T extends RigEventType>(log: EventLog, type: T) =>
  log.all().filter((e): e is EventOf<T> => e.type === type);

describe("paused status clears", () => {
  test("back from a local turn, the band stops saying paused even if the reply is unusable", async () => {
    let paused = true;
    const {
      log,
      clock: { advance },
    } = setup(
      async () => "not json",
      () => paused,
    );
    log.append({ type: "session_ready", sessionId: S, configOptions: [] });
    log.append({ type: "user_prompt", sessionId: S, text: "hi" });
    await advance(5_000);
    paused = false;
    await advance(5_000);
    const statuses = log.all().flatMap((e) => (e.type === "observer_status" ? [e.status] : []));
    expect(statuses).toEqual(["paused", "online"]);
  });
});

describe("observer debounce", () => {
  test("runs 5 s after the last activity, not before", async () => {
    const { log, clock, calls } = setup();
    log.append(agent("msg_1"));
    await clock.advance(4_000);
    log.append(agent("msg_2"));
    await clock.advance(4_000);
    expect(calls).toHaveLength(0);
    await clock.advance(1_000);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.model).toBe("acme~tiny-gguf~q4_k_m");
    expect(calls[0]?.user).toContain("[msg_2] agent: x");
  });

  test("30 new items run it at once; streamed chunks of one message count once", async () => {
    const { log, clock, calls } = setup();
    for (let i = 0; i < 40; i++) log.append(agent("msg_same", "t"));
    await settle();
    expect(calls).toHaveLength(0);
    for (let i = 0; i < 29; i++) log.append(agent(`msg_${i}`));
    await settle();
    expect(calls).toHaveLength(1);
    await clock.advance(5_000);
    expect(calls).toHaveLength(1);
  });

  test("its own events and Rig notices don't wake it", async () => {
    const { log, clock, calls } = setup();
    log.append({ type: "notice", message: "hi" });
    log.append({ type: "observer_status", model: "m", status: "online" });
    await clock.advance(10_000);
    expect(calls).toHaveLength(0);
  });
});

describe("observer results", () => {
  test("a good reply becomes an observer_result for the main session", async () => {
    const { log, clock } = setup();
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    expect(ofType(log, "observer_result")).toMatchObject([
      {
        sessionId: S,
        model: MODEL,
        overview: "Reading auth.",
        assumptions: [{ text: "Redis holds sessions", cites: ["msg_1"] }],
      },
    ]);
  });

  test("a bad reply is a logged skip, nothing shown", async () => {
    const { log, clock, skips } = setup(async () => "not json");
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    expect(ofType(log, "observer_result")).toHaveLength(0);
    expect(skips).toHaveLength(1);
    expect(skips[0]).toContain("not JSON");
  });

  test("an empty window sends nothing", async () => {
    const { log, clock, calls } = setup();
    log.append({ type: "turn_end", sessionId: S, stopReason: "end_turn" });
    await clock.advance(5_000);
    expect(calls).toHaveLength(0);
  });
});

describe("one request in flight", () => {
  test("activity during a run queues exactly one rerun after it", async () => {
    let release: (v: string) => void = () => {};
    const { log, clock, calls } = setup((n) =>
      n === 1 ? new Promise((r) => (release = r)) : Promise.resolve(GOOD),
    );
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    expect(calls).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      log.append(agent(`msg_x${i}`));
      await clock.advance(5_000);
    }
    expect(calls).toHaveLength(1);
    release(GOOD);
    await settle();
    expect(calls).toHaveLength(2);
    expect(calls[1]?.user).toContain("msg_x2");
  });
});

describe("retrying and paused", () => {
  test("a failed request: one retrying status with no detail, retries at 5 s then 15 s, back online", async () => {
    const { log, clock, calls, skips } = setup((n) =>
      n <= 2 ? Promise.reject(new RunnerError("offline", "refused")) : Promise.resolve(GOOD),
    );
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    expect(ofType(log, "observer_status")).toEqual([
      expect.objectContaining({ status: "retrying", model: MODEL }),
    ]);
    expect(ofType(log, "observer_status")[0]).not.toHaveProperty("detail");
    expect(skips).toEqual(["request failed: refused"]);
    await clock.advance(4_999);
    expect(calls).toHaveLength(1);
    await clock.advance(1);
    expect(calls).toHaveLength(2);
    expect(ofType(log, "observer_status")).toHaveLength(1);
    await clock.advance(15_000);
    expect(calls).toHaveLength(3);
    expect(ofType(log, "observer_result")).toHaveLength(1);
  });

  test("after 5 s and 15 s it retries every 60 s", async () => {
    const { log, clock, calls } = setup(() => Promise.reject(new RunnerError("timeout", "slow")));
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    await clock.advance(5_000);
    await clock.advance(15_000);
    expect(calls).toHaveLength(3);
    await clock.advance(59_999);
    expect(calls).toHaveLength(3);
    await clock.advance(1);
    expect(calls).toHaveLength(4);
    await clock.advance(60_000);
    expect(calls).toHaveLength(5);
  });

  test("the last result stays while retrying", async () => {
    const { log, clock } = setup((n) =>
      n === 1 ? Promise.resolve(GOOD) : Promise.reject(new RunnerError("http", "boom")),
    );
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    log.append(agent("msg_2"));
    await clock.advance(5_000);
    expect(ofType(log, "observer_result")).toHaveLength(1);
    expect(ofType(log, "observer_status").at(-1)?.status).toBe("retrying");
  });

  test("Compute error. from llama-server is an ordinary failed request: retrying, then a retry", async () => {
    const { log, clock, calls } = setup((n) =>
      n === 1 ? Promise.reject(new RunnerError("http", "Compute error.")) : Promise.resolve(GOOD),
    );
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    expect(ofType(log, "observer_status")[0]?.status).toBe("retrying");
    await clock.advance(5_000);
    expect(calls).toHaveLength(2);
    expect(ofType(log, "observer_result")).toHaveLength(1);
  });

  test("a usable-or-not reply after retrying clears the status", async () => {
    const { log, clock } = setup((n) =>
      n === 1 ? Promise.reject(new RunnerError("offline", "x")) : Promise.resolve("not json"),
    );
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    await clock.advance(5_000);
    expect(ofType(log, "observer_status").map((e) => e.status)).toEqual(["retrying", "online"]);
  });

  test("activity while retrying waits for the backoff", async () => {
    const { log, clock, calls } = setup((n) =>
      n === 1 ? Promise.reject(new RunnerError("timeout", "slow")) : Promise.resolve(GOOD),
    );
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    log.append(agent("msg_2"));
    await clock.advance(1_000);
    expect(calls).toHaveLength(1);
    await clock.advance(4_000);
    expect(calls).toHaveLength(2);
  });

  test("no request until the runner is ready, then one at once; no status meanwhile", async () => {
    const { log, clock, calls, runner } = setup(undefined, undefined, { phase: "starting" });
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    await clock.advance(60_000);
    expect(calls).toHaveLength(0);
    expect(ofType(log, "observer_status")).toHaveLength(0);
    runner.set({ phase: "downloading", what: "Tiny", percent: 40 });
    await settle();
    expect(calls).toHaveLength(0);
    runner.set({ phase: "ready", baseUrl: "http://127.0.0.1:1", key: "k" });
    await settle();
    expect(calls).toHaveLength(1);
    expect(ofType(log, "observer_result")).toHaveLength(1);
  });

  test("a runner that turns ready with nothing to read sends nothing", async () => {
    const { calls, runner } = setup(undefined, undefined, { phase: "starting" });
    runner.set({ phase: "ready", baseUrl: "http://127.0.0.1:1", key: "k" });
    await settle();
    expect(calls).toHaveLength(0);
  });

  test("waits while a local-profile turn runs, then runs", async () => {
    let local = true;
    const { log, clock, calls } = setup(undefined, () => local);
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    expect(calls).toHaveLength(0);
    expect(ofType(log, "observer_status")).toMatchObject([{ status: "paused" }]);
    local = false;
    await clock.advance(5_000);
    expect(calls).toHaveLength(1);
  });

  test("dispose stops timers and drops a reply still in flight", async () => {
    let release: (v: string) => void = () => {};
    const { log, clock, observer } = setup(() => new Promise((r) => (release = r)));
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    observer.dispose();
    release(GOOD);
    await settle();
    log.append(agent("msg_2"));
    expect(clock.pending()).toBe(0);
    expect(ofType(log, "observer_result")).toHaveLength(0);
  });
});

describe("open loops carry over", () => {
  test("the first request has none; the next lists the previous result's loops", async () => {
    const { log, clock, calls } = setup();
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    expect(calls[0]?.user).toContain("<previous_open_loops>\n(none)\n</previous_open_loops>");
    const result = ofType(log, "observer_result").at(-1);
    expect(result?.recap).toBe("Reading auth.");
    expect(result?.openLoops).toEqual(["Fix the flaky login test"]);
    log.append(agent("msg_2"));
    await clock.advance(5_000);
    expect(calls[1]?.user).toContain(
      "<previous_open_loops>\n- Fix the flaky login test\n</previous_open_loops>",
    );
  });

  test("a restored result seeds the first request", async () => {
    const { log, clock, calls } = setup();
    log.append({
      type: "observer_result",
      sessionId: S,
      model: "m",
      overview: "o",
      assumptions: [],
      summaries: {},
      openLoops: ["Come back to the retry"],
      savedAt: 5,
    });
    log.append(agent("msg_1"));
    await clock.advance(5_000);
    expect(calls[0]?.user).toContain("- Come back to the retry");
  });
});
