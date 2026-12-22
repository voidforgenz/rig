import { describe, expect, test } from "bun:test";
import { createRoot } from "solid-js";
import { createEventLog, type EventLog } from "../../../src/state/event-log.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { badgeOf } from "../../../src/state/tabs.ts";
import { createSessionView } from "../../../src/ui/session-view.ts";
import { createTabsModel } from "../../../src/ui/tabs-model.ts";

const ready = (sessionId: string): RigEventBody => ({
  type: "session_ready",
  sessionId,
  configOptions: [],
});
const question = (sessionId: string, toolCallId = "q1"): RigEventBody => ({
  type: "question",
  sessionId,
  toolCallId,
  message: "Which?",
  questions: [],
});

function setup() {
  const started: string[] = [];
  const model = createRoot(() => createTabsModel({ onWaitingStart: (id) => started.push(id) }));
  const add = (id: string) => {
    const log = createEventLog();
    const view = createSessionView(log, { schedule: (run) => run() });
    model.add(id, log, view);
    return { log, view };
  };
  return { model, add, started };
}

describe("tabs model", () => {
  test("added tabs open active and default to the name claude", () => {
    const { model, add } = setup();
    add("t1");
    add("t2");
    expect(model.tabs().tabs.map((t) => t.title)).toEqual(["claude", "claude"]);
    expect(model.active()?.id).toBe("t2");
  });

  test("only the active tab's view pushes renders", () => {
    const { model, add } = setup();
    const a = add("t1");
    const b = add("t2");
    a.log.append(ready("s1"));
    expect(a.view.renders()).toBe(0);
    model.select("t1");
    expect(a.view.renders()).toBe(1);
    b.log.append(ready("s2"));
    expect(b.view.renders()).toBe(0);
  });

  test("turn-end listeners hear the turn's end, not one prompt's of several", () => {
    const { model, add } = setup();
    const { log } = add("t1");
    const heard: string[] = [];
    model.onTurnEnd((id) => heard.push(id));
    const failure = {
      type: "failure",
      sessionId: "s1",
      kind: "turn_failed",
      message: "limit",
      recovery: "none",
    } as const;
    log.append({ type: "prompt_end", sessionId: "s1", stopReason: "end_turn" });
    log.append({ ...failure, turnGoesOn: true });
    expect(heard).toEqual([]);
    log.append(failure);
    log.append({ type: "turn_end", sessionId: "s1", stopReason: "end_turn" });
    expect(heard).toEqual(["t1", "t1"]);
  });

  test("titles follow the adapter's session title", () => {
    const { model, add } = setup();
    const a = add("t1");
    a.log.appendAll([ready("s1"), { type: "session_info", sessionId: "s1", title: "Fix auth" }]);
    expect(model.tabs().tabs[0]?.title).toBe("Fix auth");
  });

  test("background waiting shows in badges and fires once when it starts", () => {
    const { model, add, started } = setup();
    const a = add("t1");
    add("t2");
    a.log.appendAll([ready("s1"), question("s1", "q1"), question("s1", "q2")]);
    const tab = model.tabs().tabs[0];
    expect(tab && badgeOf(tab, model.waiting().t1 ?? { requests: [] })).toBe("waiting");
    expect(started).toEqual(["t1"]);
  });

  test("the active tab also fires when it starts waiting", () => {
    const { add, started } = setup();
    const a = add("t1");
    a.log.appendAll([ready("s1"), question("s1")]);
    expect(started).toEqual(["t1"]);
  });

  test("selectIndex and cycle move between tabs", () => {
    const { model, add } = setup();
    add("t1");
    add("t2");
    add("t3");
    model.selectIndex(0);
    expect(model.active()?.id).toBe("t1");
    model.cycle(-1);
    expect(model.active()?.id).toBe("t3");
    model.cycle(1);
    expect(model.active()?.id).toBe("t1");
    model.selectIndex(7);
    expect(model.active()?.id).toBe("t1");
  });

  test("remove picks a neighbour and disposes the view", () => {
    const { model, add } = setup();
    add("t1");
    const b = add("t2");
    model.remove("t2");
    expect(model.active()?.id).toBe("t1");
    b.log.append(ready("s2"));
    expect(b.view.renders()).toBe(0);
    expect(model.waiting().t2).toBeUndefined();
  });

  test("swap gives a tab a new session in place and resets its waiting", () => {
    const { model, add } = setup();
    const a = add("t1");
    a.log.appendAll([ready("s1"), question("s1")]);
    const log: EventLog = createEventLog();
    const view = createSessionView(log, { schedule: (run) => run() });
    model.swap("t1", log, view);
    log.append(ready("s9"));
    expect(model.active()?.view).toBe(view);
    expect(model.waiting().t1?.requests).toEqual([]);
    expect(model.tabs().tabs[0]?.sessionId).toBe("s9");
    a.log.append(question("s1", "q2"));
    expect(model.waiting().t1?.requests).toEqual([]);
  });

  test("finds the tab showing a session", () => {
    const { model, add } = setup();
    const a = add("t1");
    a.log.append(ready("s1"));
    expect(model.tabOfSession("s1")).toBe("t1");
    expect(model.tabOfSession("nope")).toBeUndefined();
  });
});
