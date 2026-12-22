import { describe, expect, test } from "bun:test";
import type { Question } from "../../../src/state/events.ts";
import {
  answered,
  answerOf,
  initialForm,
  type QuestionForm,
  reduceForm,
  reviewing,
  rowsOf,
} from "../../../src/state/question-form.ts";

const single: Question = {
  fieldId: "question_0",
  header: "DB",
  text: "Which database?",
  multiSelect: false,
  choices: [
    { value: "Postgres", label: "Postgres", description: "relational" },
    { value: "SQLite", label: "SQLite" },
  ],
  customFieldId: "question_0_custom",
};

const multi: Question = {
  fieldId: "question_1",
  header: "Extras",
  text: "Which extras?",
  multiSelect: true,
  choices: [
    { value: "Redis", label: "Redis" },
    { value: "Kafka", label: "Kafka" },
  ],
  customFieldId: "question_1_custom",
};

const run = (form: QuestionForm, ...actions: Parameters<typeof reduceForm>[1][]) =>
  actions.reduce(reduceForm, form);

describe("question form", () => {
  test("rows are the choices, then Other when the question offers it", () => {
    expect(rowsOf(single).map((r) => r.label)).toEqual(["Postgres", "SQLite", "Other"]);
    expect(rowsOf({ ...single, customFieldId: undefined } as Question)).toHaveLength(2);
  });

  test("single select: enter on the cursor row answers with its label", () => {
    const form = run(initialForm([single]), { type: "down" }, { type: "enter" });
    expect(form.done).toBe(true);
    expect(answerOf(form)).toEqual({ action: "accept", content: { question_0: "SQLite" } });
  });

  test("a digit picks that row and answers a single select", () => {
    const form = run(initialForm([single]), { type: "digit", n: 1 });
    expect(answerOf(form)).toEqual({ action: "accept", content: { question_0: "Postgres" } });
  });

  test("cursor wraps at both ends", () => {
    const form = run(initialForm([single]), { type: "up" });
    expect(form.cursor).toBe(2);
    expect(run(form, { type: "down" }).cursor).toBe(0);
  });

  test("multi select: space and digits toggle; enter submits the picks", () => {
    const form = run(
      initialForm([multi]),
      { type: "toggle" },
      { type: "digit", n: 2 },
      { type: "digit", n: 1 },
      { type: "enter" },
    );
    expect(answerOf(form)).toEqual({ action: "accept", content: { question_1: ["Kafka"] } });
  });

  test("Other opens a text line; its text becomes the custom answer", () => {
    let form = run(initialForm([single]), { type: "digit", n: 3 });
    expect(form.editingOther).toBe(true);
    expect(form.done).toBe(false);
    form = run(form, { type: "otherText", text: "DuckDB" }, { type: "enter" });
    expect(answerOf(form)).toEqual({
      action: "accept",
      content: { question_0_custom: "DuckDB" },
    });
  });

  test("multi select keeps picks alongside Other text", () => {
    const form = run(
      initialForm([multi]),
      { type: "toggle" },
      { type: "digit", n: 3 },
      { type: "otherText", text: "NATS" },
      { type: "enter" },
      { type: "enter" },
    );
    expect(answerOf(form)).toEqual({
      action: "accept",
      content: { question_1: ["Redis"], question_1_custom: "NATS" },
    });
  });

  test("empty Other text closes the line without answering", () => {
    const form = run(initialForm([single]), { type: "digit", n: 3 }, { type: "enter" });
    expect(form.editingOther).toBe(false);
    expect(form.done).toBe(false);
  });

  test("several questions step one at a time, then a review, and answer together", () => {
    let form = run(initialForm([single, multi]), { type: "digit", n: 2 });
    expect(form.done).toBe(false);
    expect(form.index).toBe(1);
    expect(form.cursor).toBe(0);
    form = run(form, { type: "toggle" }, { type: "enter" });
    expect(reviewing(form)).toBe(true);
    expect(form.done).toBe(false);
    form = run(form, { type: "enter" });
    expect(answerOf(form)).toEqual({
      action: "accept",
      content: { question_0: "SQLite", question_1: ["Redis"] },
    });
  });

  describe("tabs", () => {
    test("left goes back with the earlier pick kept; right goes forward", () => {
      let form = run(initialForm([single, multi]), { type: "digit", n: 2 }, { type: "left" });
      expect(form.index).toBe(0);
      expect(form.picks.question_0).toEqual(["SQLite"]);
      expect(form.cursor).toBe(1);
      form = run(form, { type: "right" });
      expect(form.index).toBe(1);
      form = run(form, { type: "right" });
      expect(reviewing(form)).toBe(true);
      expect(run(form, { type: "right" }).index).toBe(form.index);
      expect(run(initialForm([single, multi]), { type: "left" }).index).toBe(0);
    });

    test("a changed pick replaces the old one", () => {
      const form = run(
        initialForm([single, multi]),
        { type: "digit", n: 2 },
        { type: "left" },
        { type: "digit", n: 1 },
        { type: "right" },
        { type: "enter" },
      );
      expect(answerOf(form)).toEqual({ action: "accept", content: { question_0: "Postgres" } });
    });

    test("the review ignores picks and arrows up/down; Enter sends", () => {
      const at = run(initialForm([single, multi]), { type: "right" }, { type: "right" });
      expect(run(at, { type: "digit", n: 1 })).toBe(at);
      expect(run(at, { type: "down" })).toBe(at);
      expect(run(at, { type: "enter" }).done).toBe(true);
    });

    test("answered says which questions have a pick or Other text", () => {
      const form = run(
        initialForm([single, multi]),
        { type: "right" },
        { type: "digit", n: 3 },
        { type: "otherText", text: "NATS" },
      );
      expect(answered(form, single)).toBe(false);
      expect(answered(form, multi)).toBe(true);
    });

    test("one question has no review and no tabs", () => {
      const form = initialForm([single]);
      expect(run(form, { type: "right" })).toBe(form);
      expect(run(form, { type: "digit", n: 1 }).done).toBe(true);
    });

    test("arrows do nothing while the Other line is open", () => {
      const form = run(initialForm([single, multi]), { type: "digit", n: 3 });
      expect(run(form, { type: "left" })).toBe(form);
      expect(run(form, { type: "right" })).toBe(form);
    });
  });

  test("decline answers decline", () => {
    const form = run(initialForm([single]), { type: "decline" });
    expect(answerOf(form)).toEqual({ action: "decline" });
  });

  test("no answer until done", () => {
    expect(answerOf(initialForm([single]))).toBeUndefined();
  });

  test("a digit past the rows does nothing", () => {
    const form = initialForm([single]);
    expect(run(form, { type: "digit", n: 9 })).toBe(form);
  });
});
