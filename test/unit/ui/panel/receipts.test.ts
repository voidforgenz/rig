import { describe, expect, test } from "bun:test";
import type { AssumptionEntry } from "../../../../src/state/assumptions.ts";
import {
  initialTranscript,
  type TranscriptItem,
  type TranscriptState,
} from "../../../../src/state/transcript.ts";
import {
  bestSentence,
  type Cited,
  citedIn,
  receiptOf,
  sourceLabel,
} from "../../../../src/ui/panel/receipts.ts";

const entry = (source: "agent" | "observer", cites: string[], text = "x"): AssumptionEntry => ({
  id: `${source}:1`,
  source,
  text,
  cites,
  sessionId: "m",
  at: 1000,
});

describe("bestSentence", () => {
  const message =
    "Reading the detector first. Triggering all four rules with harmless actions, all inside the scratchpad folder. Then I check the panel.";

  test("picks the sentence sharing the most words with the claim", () => {
    expect(bestSentence(message, "Testing in a scratchpad folder is fine")).toBe(
      "Triggering all four rules with harmless actions, all inside the scratchpad folder.",
    );
  });

  test("falls back to the first sentence when nothing matches", () => {
    expect(bestSentence(message, "Unrelated claim about billing")).toBe(
      "Reading the detector first.",
    );
  });

  test("ties go to the earlier sentence", () => {
    expect(bestSentence("Panel one. Panel two.", "the panel")).toBe("Panel one.");
  });

  test("line breaks split sentences and markdown marks are dropped", () => {
    expect(
      bestSentence("Intro line\n- **Risk counts** once per `tool` call", "risk counts per call"),
    ).toBe("Risk counts once per tool call");
  });

  test("Assumption: lines are never quoted", () => {
    expect(
      bestSentence(
        "Assumption: the scratchpad is fine.\nI write to the scratchpad.",
        "scratchpad fine",
      ),
    ).toBe("I write to the scratchpad.");
  });

  test("an empty message gives an empty quote", () => {
    expect(bestSentence("  \n ", "anything")).toBe("");
  });
});

describe("receiptOf", () => {
  const items: Record<string, Cited> = {
    m1: { kind: "message", text: "Opening. The scratchpad holds the demo." },
    t1: { kind: "tool", title: "Edit src/auth/login.ts" },
  };
  const find = (id: string) => items[id];

  test("Claude's own line quotes nothing", () => {
    expect(receiptOf(entry("agent", ["m1"]), find)).toEqual({ from: "self" });
  });

  test("an observer guess quotes the best sentence of its cited message", () => {
    expect(receiptOf(entry("observer", ["m1"], "the scratchpad demo"), find)).toEqual({
      from: "message",
      quote: "The scratchpad holds the demo.",
    });
  });

  test("a tool citation quotes the tool's title", () => {
    expect(receiptOf(entry("observer", ["t1"]), find)).toEqual({
      from: "tool",
      quote: "Edit src/auth/login.ts",
    });
  });

  test("the first citation still in the transcript wins", () => {
    expect(receiptOf(entry("observer", ["gone", "t1"]), find).from).toBe("tool");
  });

  test("a cited message with nothing but Assumption lines gives no quote", () => {
    const only = (id: string) =>
      id === "m2" ? ({ kind: "message", text: "Assumption: x is y" } as const) : undefined;
    expect(receiptOf(entry("observer", ["m2"]), only)).toEqual({ from: "message" });
  });

  test("no citation found gives no quote", () => {
    expect(receiptOf(entry("observer", ["gone"]), find)).toEqual({ from: "unknown" });
  });
});

describe("citedIn", () => {
  const tr = (items: TranscriptItem[]): TranscriptState => ({
    ...initialTranscript("m"),
    items,
    index: Object.fromEntries(items.map((item, i) => [item.key, i])),
  });

  test("finds an agent message by its id and a tool call by its toolCallId", () => {
    const t = tr([
      { kind: "agent", key: "a1", messageId: "msg_1", text: "Hello there." },
      {
        kind: "tool",
        key: "tool:t1",
        toolCallId: "t1",
        title: "Edit a.ts",
        status: "completed",
        content: [],
      },
    ] as TranscriptItem[]);
    expect(citedIn(t, "msg_1")).toEqual({ kind: "message", text: "Hello there." });
    expect(citedIn(t, "t1")).toEqual({ kind: "tool", title: "Edit a.ts" });
    expect(citedIn(t, "nope")).toBeUndefined();
  });

  test("a user message is never a citation", () => {
    const t = tr([{ kind: "user", key: "u1", messageId: "msg_u", text: "hi" }] as TranscriptItem[]);
    expect(citedIn(t, "msg_u")).toBeUndefined();
  });
});

describe("sourceLabel", () => {
  test.each([
    ["self", "stated by Claude"],
    ["message", "observer, from Claude's message"],
    ["tool", "observer, from a tool call"],
    ["unknown", "guessed by the observer"],
  ] as const)("%p reads %p", (from, label) => {
    expect(sourceLabel(from)).toBe(label);
  });
});
