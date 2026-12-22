import { describe, expect, test } from "bun:test";
import { initialAssumptions, reduceAssumptions } from "../../../src/state/assumptions.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { stamp } from "../../support/events.ts";

const S = "main";
const fold = (bodies: RigEventBody[]) =>
  stamp(bodies).reduce(reduceAssumptions, initialAssumptions(S)).items;

const chunk = (messageId: string, text: string, sessionId = S): RigEventBody => ({
  type: "message_chunk",
  sessionId,
  role: "agent",
  messageId,
  text,
});

const result = (assumptions: Array<{ text: string; cites: string[] }>): RigEventBody => ({
  type: "observer_result",
  sessionId: S,
  model: "m",
  overview: "o",
  assumptions,
  summaries: {},
});

describe("agent-stated assumptions", () => {
  test("a line starting with Assumption: becomes an entry citing its message", () => {
    const items = fold([
      chunk("msg_1", "Plan first.\nAssumption: the API is "),
      chunk("msg_1", "REST, not GraphQL.\nThen edit."),
    ]);
    expect(items).toEqual([
      {
        id: "agent:msg_1:0",
        source: "agent",
        text: "the API is REST, not GraphQL.",
        cites: ["msg_1"],
        sessionId: S,
        at: 1000,
      },
    ]);
  });

  test("list markers and bold around the prefix still count", () => {
    const items = fold([chunk("msg_1", "- **Assumption:** tests use bun\n* Assumption: no CI")]);
    expect(items.map((i) => i.text)).toEqual(["no CI", "tests use bun"]);
  });

  test("the word mid-sentence, thoughts and user text do not count", () => {
    const items = fold([
      chunk("msg_1", "My Assumption: is wrong"),
      {
        type: "message_chunk",
        sessionId: S,
        role: "thought",
        messageId: "t",
        text: "Assumption: x",
      },
      { type: "message_chunk", sessionId: S, role: "user", messageId: "u", text: "Assumption: y" },
    ]);
    expect(items).toEqual([]);
  });

  test("subagent messages count, citing the subagent's message", () => {
    const items = fold([chunk("msg_c", "Assumption: only src/ matters", "child")]);
    expect(items[0]).toMatchObject({ sessionId: "child", cites: ["msg_c"] });
  });

  test("an empty Assumption: line is ignored", () => {
    expect(fold([chunk("msg_1", "Assumption:   \n")])).toEqual([]);
  });
});

describe("observer assumptions", () => {
  test("newest first, after agent ones of the same age order", () => {
    const items = fold([
      chunk("msg_1", "Assumption: a"),
      result([{ text: "b", cites: ["toolu_1"] }]),
    ]);
    expect(items.map((i) => [i.source, i.text])).toEqual([
      ["observer", "b"],
      ["agent", "a"],
    ]);
  });

  test("accumulate across runs; the same text (case and spaces aside) is kept once", () => {
    const items = fold([
      result([{ text: "Uses Postgres", cites: ["toolu_1"] }]),
      result([
        { text: "uses  postgres", cites: ["toolu_2"] },
        { text: "Port 5432", cites: [] },
      ]),
    ]);
    expect(items.map((i) => i.text)).toEqual(["Port 5432", "Uses Postgres"]);
  });

  test("session_reset clears everything", () => {
    const items = fold([
      chunk("msg_1", "Assumption: a"),
      result([{ text: "b", cites: [] }]),
      { type: "session_reset", sessionId: S, reason: "restart" },
    ]);
    expect(items).toEqual([]);
  });
});
