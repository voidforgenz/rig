import { describe, expect, test } from "bun:test";
import type { RigEvent, RigEventBody } from "../../../src/state/events.ts";
import {
  detectFinish,
  type FinishState,
  initialFinish,
  initialFreshStart,
  reduceFreshStart,
} from "../../../src/state/fresh-start.ts";
import { handoffPrompt } from "../../../src/state/handoff.ts";
import type { PlanEntry } from "../../../src/state/stages.ts";

const SID = "s1";
let seq = 0;
const ev = (body: RigEventBody): RigEvent => ({ ...body, seq: ++seq, at: 0 }) as RigEvent;
const plan = (entries: PlanEntry[], sessionId = SID) => ev({ type: "plan", sessionId, entries });
const turnEnd = (sessionId = SID) => ev({ type: "turn_end", sessionId, stopReason: "end_turn" });
const done = (content: string): PlanEntry => ({ content, status: "completed" });

/** Folds the events and returns the final state and every event that fired. */
function run(events: RigEvent[], start: FinishState = initialFinish(SID)) {
  let state = start;
  const fired: number[] = [];
  for (const e of events) {
    const out = detectFinish(state, e);
    state = out.state;
    if (out.finished) fired.push(e.seq);
  }
  return { state, fired };
}

describe("detectFinish", () => {
  test("a restored list that was already done had its offer back then", () => {
    const restored = ev({
      type: "plan",
      sessionId: SID,
      entries: [done("a")],
      savedAt: 1,
    } as RigEventBody);
    expect(run([restored, turnEnd()]).fired).toEqual([]);
  });

  test("does not fire mid-turn, only on turn_end with every entry completed", () => {
    const p = plan([done("a"), done("b")]);
    const end = turnEnd();
    expect(run([p]).fired).toEqual([]);
    expect(run([p, end]).fired).toEqual([end.seq]);
  });

  test("does not fire while any entry is open", () => {
    expect(
      run([plan([done("a"), { content: "b", status: "in_progress" }]), turnEnd()]).fired,
    ).toEqual([]);
  });

  test("fires once per list; a new list that completes fires again", () => {
    const first = turnEnd();
    const again = turnEnd();
    const second = turnEnd();
    const { fired } = run([
      plan([done("a")]),
      first,
      again,
      plan([{ content: "c", status: "pending" }]),
      plan([done("c")]),
      second,
    ]);
    expect(fired).toEqual([first.seq, second.seq]);
  });

  test("never fires with no list", () => {
    expect(run([turnEnd(), plan([]), turnEnd()]).fired).toEqual([]);
  });

  test("ignores other sessions (subagents)", () => {
    expect(run([plan([done("a")], "child"), turnEnd("child"), turnEnd()]).fired).toEqual([]);
  });

  test("a hidden handoff turn's turn_end never fires", () => {
    const handoff = ev({ type: "user_prompt", sessionId: SID, text: handoffPrompt([]) });
    const { fired, state } = run([handoff, plan([done("a")]), turnEnd()]);
    expect(fired).toEqual([]);
    const next = turnEnd();
    expect(
      run([ev({ type: "user_prompt", sessionId: SID, text: "go" }), next], state).fired,
    ).toEqual([next.seq]);
  });

  test("a list already complete when a resumed session is ready is not offered again", () => {
    const ready = ev({ type: "session_ready", sessionId: SID, configOptions: [] });
    expect(run([plan([done("a")]), ready, turnEnd()]).fired).toEqual([]);
  });
});

describe("reduceFreshStart", () => {
  test("follows offered, drafted and closed for its session", () => {
    let s = initialFreshStart(SID);
    s = reduceFreshStart(s, ev({ type: "fresh_start", sessionId: SID, phase: "offered" }));
    expect(s.phase).toBe("offered");
    s = reduceFreshStart(
      s,
      ev({ type: "fresh_start", sessionId: SID, phase: "drafted", draft: "Continue X" }),
    );
    expect(s).toMatchObject({ phase: "drafted", draft: "Continue X" });
    s = reduceFreshStart(s, ev({ type: "fresh_start", sessionId: "other", phase: "closed" }));
    expect(s.phase).toBe("drafted");
    s = reduceFreshStart(s, ev({ type: "fresh_start", sessionId: SID, phase: "closed" }));
    expect(s.phase).toBe("closed");
    expect(s.draft).toBeUndefined();
  });
});
