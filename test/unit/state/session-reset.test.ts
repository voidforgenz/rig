import { describe, expect, test } from "bun:test";
import { initialContext, reduceContext } from "../../../src/state/context.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { initialSubagents, reduceSubagents } from "../../../src/state/subagents.ts";
import { initialTabs, reduceTabs } from "../../../src/state/tabs.ts";
import { initialTranscript, reduceTranscript } from "../../../src/state/transcript.ts";
import { initialWaiting, reduceWaiting } from "../../../src/state/waiting.ts";
import { stamp } from "../../support/events.ts";

const S = "main";
const before: RigEventBody[] = [
  { type: "message_chunk", sessionId: S, role: "agent", messageId: "m", text: "hi" },
  { type: "usage", sessionId: S, used: 5, size: 10 },
  { type: "subagent", sessionId: S, childSessionId: "c", state: "running" },
  {
    type: "permission_request",
    sessionId: S,
    toolCallId: "p",
    title: "rm",
    content: [],
    options: [],
    isPlanApproval: false,
  },
];
const reset: RigEventBody = { type: "session_reset", sessionId: S, reason: "restart" };

describe("session_reset (restart + replay)", () => {
  const events = stamp([...before, reset]);

  test("clears transcript, subagents, context and waiting for the session", () => {
    expect(events.reduce(reduceTranscript, initialTranscript(S))).toEqual(initialTranscript(S));
    expect(events.reduce(reduceSubagents, initialSubagents(S))).toEqual(initialSubagents(S));
    expect(events.reduce(reduceContext, initialContext(S))).toEqual(initialContext(S));
    expect(events.reduce(reduceWaiting, initialWaiting())).toEqual(initialWaiting());
  });

  test("a reset for another session is ignored", () => {
    const [other] = stamp([{ type: "session_reset", sessionId: "x", reason: "restart" }], 99);
    const t = stamp(before).reduce(reduceTranscript, initialTranscript(S));
    expect(reduceTranscript(t, other as never)).toBe(t);
  });

  test("marks the tab idle", () => {
    let tabs = reduceTabs(initialTabs(), {
      type: "open",
      tabId: "a",
      title: "A",
      profile: "default",
    });
    tabs = reduceTabs(tabs, {
      type: "event",
      tabId: "a",
      event: stamp([{ type: "user_prompt", sessionId: S, text: "x" }])[0] as never,
    });
    tabs = reduceTabs(tabs, { type: "event", tabId: "a", event: stamp([reset], 2)[0] as never });
    expect(tabs.tabs[0]?.status).toBe("idle");
  });
});

describe("failure events", () => {
  test("become transcript rows and end a running tab's turn", () => {
    const failure: RigEventBody = {
      type: "failure",
      sessionId: S,
      kind: "adapter_stopped",
      message: "Adapter stopped.",
      recovery: "restart",
    };
    const t = stamp([failure]).reduce(reduceTranscript, initialTranscript(S));
    expect(t.items[0]).toMatchObject({
      kind: "failure",
      failureKind: "adapter_stopped",
      message: "Adapter stopped.",
      recovery: "restart",
    });

    let tabs = reduceTabs(initialTabs(), {
      type: "open",
      tabId: "a",
      title: "A",
      profile: "default",
    });
    tabs = reduceTabs(tabs, {
      type: "event",
      tabId: "a",
      event: stamp([{ type: "user_prompt", sessionId: S, text: "x" }])[0] as never,
    });
    tabs = reduceTabs(tabs, { type: "event", tabId: "a", event: stamp([failure], 2)[0] as never });
    expect(tabs.tabs[0]?.status).toBe("idle");
  });

  test("a failure before the session id is known still shows", () => {
    const t = stamp([
      { type: "failure", kind: "start_failed", message: "Couldn't start", recovery: "retry" },
    ]).reduce(reduceTranscript, initialTranscript(""));
    expect(t.items).toHaveLength(1);
  });
});
