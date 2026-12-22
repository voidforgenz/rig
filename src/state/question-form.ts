/**
 * The AskUserQuestion window's state: one question at a time, a cursor over its
 * choices plus an optional "Other" row, picks, and the Other text. With several questions they are
 * tabs (left/right move freely, picks kept) and a review step after the last sends them. `answerOf`
 * builds the form content the adapter reads back (`question_N` = label or labels,
 * `question_N_custom` = text; see claude-agent-acp `applyAskElicitationResponse`).
 */
import type { Question } from "./events.ts";

/** What the adapter gets back for a question. */
export type QuestionAnswer =
  | { action: "accept"; content: Record<string, string | string[]> }
  | { action: "decline" }
  | { action: "cancel" };

export interface QuestionRow {
  label: string;
  description?: string;
  /** The choice's value; absent on the Other row. */
  value?: string;
}

export interface QuestionForm {
  questions: Question[];
  /** The current question; `questions.length` is the review step. */
  index: number;
  cursor: number;
  picks: Record<string, string[]>;
  other: Record<string, string>;
  editingOther: boolean;
  done: boolean;
  declined: boolean;
}

export type FormAction =
  | { type: "up" }
  | { type: "down" }
  | { type: "left" }
  | { type: "right" }
  | { type: "toggle" }
  | { type: "digit"; n: number }
  | { type: "enter" }
  | { type: "otherText"; text: string }
  | { type: "decline" };

export function initialForm(questions: Question[]): QuestionForm {
  return {
    questions,
    index: 0,
    cursor: 0,
    picks: {},
    other: {},
    editingOther: false,
    done: questions.length === 0,
    declined: false,
  };
}

export function rowsOf(q: Question): QuestionRow[] {
  const rows: QuestionRow[] = q.choices.map((c) =>
    c.description === undefined
      ? { label: c.label, value: c.value }
      : { label: c.label, description: c.description, value: c.value },
  );
  if (q.customFieldId !== undefined) rows.push({ label: "Other" });
  return rows;
}

export function currentQuestion(form: QuestionForm): Question | undefined {
  return form.questions[form.index];
}

/** The form is on its review step: every question has been passed. */
export function reviewing(form: QuestionForm): boolean {
  return form.questions.length > 1 && form.index === form.questions.length;
}

/** `q` has a pick or Other text. */
export function answered(form: QuestionForm, q: Question): boolean {
  return (form.picks[q.fieldId]?.length ?? 0) > 0 || (form.other[q.fieldId] ?? "").trim() !== "";
}

/** Move to tab `index`, the cursor on its first pick. */
function goTo(form: QuestionForm, index: number): QuestionForm {
  const q = form.questions[index];
  const pick = q ? form.picks[q.fieldId]?.[0] : undefined;
  const at = q && pick !== undefined ? rowsOf(q).findIndex((r) => r.value === pick) : -1;
  return { ...form, index, cursor: Math.max(0, at), editingOther: false };
}

export function reduceForm(form: QuestionForm, action: FormAction): QuestionForm {
  if (form.done) return form;
  const tabs = form.questions.length > 1;
  if ((action.type === "left" || action.type === "right") && (!tabs || form.editingOther)) {
    return form;
  }
  if (action.type === "left") return form.index === 0 ? form : goTo(form, form.index - 1);
  if (action.type === "right") {
    return form.index >= form.questions.length ? form : goTo(form, form.index + 1);
  }
  if (reviewing(form)) {
    if (action.type === "enter") return { ...form, done: true };
    if (action.type === "decline") return { ...form, done: true, declined: true };
    return form;
  }
  const q = currentQuestion(form);
  if (!q) return form;
  const rows = rowsOf(q);

  switch (action.type) {
    case "up":
    case "down": {
      if (form.editingOther) return form;
      const step = action.type === "up" ? -1 : 1;
      return { ...form, cursor: (form.cursor + step + rows.length) % rows.length };
    }
    case "decline":
      return { ...form, done: true, declined: true, editingOther: false };
    case "otherText":
      return { ...form, other: { ...form.other, [q.fieldId]: action.text } };
    case "digit": {
      if (form.editingOther) return form;
      const at = action.n - 1;
      if (at < 0 || at >= rows.length) return form;
      return activate({ ...form, cursor: at }, q, rows, q.multiSelect ? "toggle" : "pick");
    }
    case "toggle":
      if (form.editingOther || !q.multiSelect) return form;
      return activate(form, q, rows, "toggle");
    case "enter": {
      if (form.editingOther) {
        const text = (form.other[q.fieldId] ?? "").trim();
        const closed = { ...form, editingOther: false };
        if (text === "" || q.multiSelect) return closed;
        return advance({ ...closed, picks: { ...form.picks, [q.fieldId]: [] } });
      }
      if (q.multiSelect) return advance(form);
      return activate(form, q, rows, "pick");
    }
  }
}

function activate(
  form: QuestionForm,
  q: Question,
  rows: QuestionRow[],
  how: "pick" | "toggle",
): QuestionForm {
  const row = rows[form.cursor];
  if (!row) return form;
  if (row.value === undefined) return { ...form, editingOther: true };
  const value = row.value;
  if (how === "pick") {
    const other = { ...form.other };
    delete other[q.fieldId];
    return advance({ ...form, other, picks: { ...form.picks, [q.fieldId]: [value] } });
  }
  const current = form.picks[q.fieldId] ?? [];
  const next = current.includes(value) ? current.filter((v) => v !== value) : [...current, value];
  return { ...form, picks: { ...form.picks, [q.fieldId]: next } };
}

/** On to the next tab, the review after the last; a lone question is answered at once. */
function advance(form: QuestionForm): QuestionForm {
  return form.questions.length === 1 ? { ...form, done: true } : goTo(form, form.index + 1);
}

/** The elicitation response, once the form is done. */
export function answerOf(form: QuestionForm): QuestionAnswer | undefined {
  if (!form.done) return undefined;
  if (form.declined) return { action: "decline" };
  const content: Record<string, string | string[]> = {};
  for (const q of form.questions) {
    const picks = form.picks[q.fieldId] ?? [];
    if (q.multiSelect && picks.length > 0) content[q.fieldId] = picks;
    else if (!q.multiSelect && picks[0] !== undefined) content[q.fieldId] = picks[0];
    const other = (form.other[q.fieldId] ?? "").trim();
    if (other !== "" && q.customFieldId !== undefined) content[q.customFieldId] = other;
  }
  return { action: "accept", content };
}
