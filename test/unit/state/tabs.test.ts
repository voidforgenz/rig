import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import {
  badgeOf,
  initialTabs,
  reduceTabs,
  type TabsAction,
  type TabsState,
  waitingAcrossTabs,
} from "../../../src/state/tabs.ts";
import { initialWaiting, reduceWaiting } from "../../../src/state/waiting.ts";
import { stamp } from "../../support/events.ts";

describe("local tabs", () => {
  const opened = reduceTabs(initialTabs(), {
    type: "open",
    tabId: "a",
    title: "qwen3-coder",
    profile: "local",
    model: "qwen3-coder",
  });

  test("a local tab keeps its profile and model", () => {
    expect(opened.tabs[0]).toMatchObject({ profile: "local", model: "qwen3-coder" });
  });

  test("reset keeps the profile and takes the new model, named after it", () => {
    const next = reduceTabs(opened, { type: "reset", tabId: "a", model: "qwen3.5:9b" });
    expect(next.tabs[0]).toMatchObject({
      profile: "local",
      model: "qwen3.5:9b",
      title: "qwen3.5:9b",
    });
  });

  test("reset without a model keeps the current one", () => {
    const next = reduceTabs(opened, { type: "reset", tabId: "a" });
    expect(next.tabs[0]).toMatchObject({ model: "qwen3-coder", title: "qwen3-coder" });
  });
});

const run = (actions: TabsAction[], from: TabsState = initialTabs()) =>
  actions.reduce(reduceTabs, from);
const ev = (tabId: string, body: RigEventBody, seq = 1): TabsAction => ({
  type: "event",
  tabId,
  event: stamp([body], seq)[0] as never,
});
const open = (tabId: string, title = tabId): TabsAction => ({
  type: "open",
  tabId,
  title,
  profile: "default",
});

describe("tabs reducer: reset", () => {
  test("reset forgets the session so the next session_ready claims the tab", () => {
    let s = reduceTabs(initialTabs(), {
      type: "open",
      tabId: "t",
      title: "Old",
      profile: "default",
      sessionId: "s1",
    });
    s = reduceTabs(s, { type: "reset", tabId: "t" });
    expect(s.tabs[0]).toEqual({
      id: "t",
      title: "claude",
      profile: "default",
      status: "idle",
      unseen: false,
    });
  });
});

describe("tabs reducer", () => {
  test("open adds and activates; select switches", () => {
    const state = run([open("a"), open("b"), { type: "select", tabId: "a" }]);
    expect(state.tabs.map((t) => t.id)).toEqual(["a", "b"]);
    expect(state.activeId).toBe("a");
    expect(state.tabs[0]).toMatchObject({
      title: "a",
      profile: "default",
      status: "idle",
      unseen: false,
    });
  });

  test("close activates the right neighbour, else the left, else none", () => {
    const three = run([open("a"), open("b"), open("c"), { type: "select", tabId: "b" }]);
    expect(run([{ type: "close", tabId: "b" }], three).activeId).toBe("c");
    expect(
      run(
        [
          { type: "select", tabId: "c" },
          { type: "close", tabId: "c" },
        ],
        three,
      ).activeId,
    ).toBe("b");
    expect(run([{ type: "close", tabId: "a" }], run([open("a")])).activeId).toBeUndefined();
    expect(run([{ type: "close", tabId: "a" }], three).activeId).toBe("b");
  });

  test("prompt marks running; turn end marks idle and unseen only in the background", () => {
    let state = run([open("a"), open("b")]); // b active
    state = run([ev("a", { type: "user_prompt", sessionId: "s", text: "x" })], state);
    expect(state.tabs[0]?.status).toBe("running");
    state = run(
      [
        ev("a", { type: "turn_end", sessionId: "s", stopReason: "end_turn" }),
        ev("b", { type: "turn_end", sessionId: "s", stopReason: "end_turn" }),
      ],
      state,
    );
    expect(state.tabs.map((t) => [t.status, t.unseen])).toEqual([
      ["idle", true],
      ["idle", false],
    ]);
    state = run([{ type: "select", tabId: "a" }], state);
    expect(state.tabs[0]?.unseen).toBe(false);
  });

  test("session title updates the tab title", () => {
    const state = run([
      open("a", "new session"),
      ev("a", { type: "session_ready", sessionId: "s", configOptions: [] }),
      ev("a", { type: "session_info", sessionId: "child", title: "Child title" }),
      ev("a", { type: "session_info", sessionId: "s", title: "Rename getToken" }),
    ]);
    expect(state.tabs[0]).toMatchObject({ sessionId: "s", title: "Rename getToken" });
  });

  test("actions for unknown tabs and irrelevant events return the same state", () => {
    const state = run([open("a")]);
    expect(reduceTabs(state, { type: "select", tabId: "zz" })).toBe(state);
    expect(reduceTabs(state, { type: "close", tabId: "zz" })).toBe(state);
    expect(
      reduceTabs(state, ev("zz", { type: "turn_end", sessionId: "s", stopReason: "end_turn" })),
    ).toBe(state);
    expect(reduceTabs(state, ev("a", { type: "mode", sessionId: "s", modeId: "plan" }))).toBe(
      state,
    );
  });

  test("opening an existing tab id is a no-op", () => {
    const state = run([open("a")]);
    expect(reduceTabs(state, open("a"))).toBe(state);
  });
});

describe("badges and waiting across tabs", () => {
  const waitingWith = (bodies: RigEventBody[]) =>
    stamp(bodies).reduce(reduceWaiting, initialWaiting());
  const perm: RigEventBody = {
    type: "permission_request",
    sessionId: "s",
    toolCallId: "p",
    title: "rm",
    content: [],
    options: [],
    isPlanApproval: false,
  };
  const question: RigEventBody = {
    type: "question",
    sessionId: "s",
    toolCallId: "q",
    message: "?",
    questions: [],
  };
  const tab = {
    id: "a",
    title: "A",
    profile: "default" as const,
    status: "idle" as const,
    unseen: false,
  };

  test("permission beats waiting; unseen turn end is waiting; otherwise none", () => {
    expect(badgeOf(tab, waitingWith([question, perm]))).toBe("permission");
    expect(badgeOf(tab, waitingWith([question]))).toBe("waiting");
    expect(badgeOf({ ...tab, unseen: true }, initialWaiting())).toBe("waiting");
    expect(badgeOf(tab, initialWaiting())).toBeUndefined();
  });

  test("waitingAcrossTabs lists every tab's requests with the tab title, oldest first", () => {
    const tabs = run([open("a", "Alpha"), open("b", "Beta")]);
    const rows = waitingAcrossTabs(tabs, {
      a: stamp([perm], 1, 5000).reduce(reduceWaiting, initialWaiting()),
      b: stamp([question], 1, 1000).reduce(reduceWaiting, initialWaiting()),
    });
    expect(rows.map((r) => [r.tabId, r.tabTitle, r.request.kind])).toEqual([
      ["b", "Beta", "question"],
      ["a", "Alpha", "permission"],
    ]);
  });
});

describe("tabs reducer: overlapping prompts", () => {
  test("a tab runs on, unseen dot and all, until the turn ends", () => {
    const first = run([
      open("a"),
      open("b"),
      ev("a", { type: "user_prompt", sessionId: "s", text: "x" }),
      ev("a", { type: "prompt_end", sessionId: "s", stopReason: "end_turn" }),
      ev("a", {
        type: "failure",
        sessionId: "s",
        kind: "turn_failed",
        message: "limit",
        recovery: "none",
        turnGoesOn: true,
      }),
    ]);
    const a = (s: TabsState) => s.tabs.find((t) => t.id === "a");
    expect(a(first)).toMatchObject({ status: "running", unseen: false });
    const ended = run(
      [ev("a", { type: "turn_end", sessionId: "s", stopReason: "end_turn" })],
      first,
    );
    expect(a(ended)?.status).toBe("idle");
  });
});
