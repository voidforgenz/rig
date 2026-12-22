/** The answer being built for the question at the front of the queue. */
import type { InputRenderable, KeyEvent, ScrollBoxRenderable } from "@opentui/core";
import { type Accessor, createEffect, createSignal, on } from "solid-js";
import {
  answerOf,
  type FormAction,
  initialForm,
  type QuestionForm,
  reduceForm,
} from "../../state/question-form.ts";
import type { SessionActions } from "../actions.ts";
import type { ActiveSession } from "./active-session.ts";

export interface QuestionModel {
  form: Accessor<QuestionForm | undefined>;
  /** The Other line is open, so typed keys belong to it. */
  typing(): boolean;
  /** Esc in the Other line. */
  closeOther(): void;
  dispatch(action: FormAction): void;
  onKey(key: KeyEvent): void;
  /** Called by the window's refs. */
  attachOther(input: InputRenderable): void;
  attachBox(box: ScrollBoxRenderable): void;
}

export function createQuestion(opts: {
  active: ActiveSession;
  actions: Pick<SessionActions, "answerQuestion">;
  /** The docked window has the keys. */
  focused(): boolean;
  /** One of the user's windows is on top of the question. */
  covered(): boolean;
}): QuestionModel {
  let otherInput: InputRenderable | undefined;
  /** The question's text, when it is taller than the window allows. */
  let box: ScrollBoxRenderable | undefined;
  const [form, setForm] = createSignal<QuestionForm>();
  const item = () => {
    const row = opts.active.requestItem();
    return row?.kind === "question" ? row : undefined;
  };
  // A fresh form for each question that reaches the front of the queue.
  createEffect(
    on(
      () => item()?.toolCallId,
      () => {
        const question = item();
        setForm(question ? initialForm(question.questions) : undefined);
      },
    ),
  );
  // The Other line owns the keyboard focus while it is open.
  createEffect(() => {
    const editing = form()?.editingOther;
    if (opts.focused() && editing && !opts.covered()) otherInput?.focus();
    else otherInput?.blur();
  });

  const dispatch = (action: FormAction) => {
    const question = item();
    const current = form();
    if (!question || !current) return;
    const next = reduceForm(current, action);
    setForm(next);
    // Each question's text starts at its top.
    if (next.index !== current.index) box?.scrollTo(0);
    const answer = answerOf(next);
    if (answer) opts.actions.answerQuestion(question.toolCallId, answer);
  };

  return {
    form,
    typing: () => form()?.editingOther === true,
    closeOther: () => void setForm((f) => (f ? { ...f, editingOther: false } : f)),
    dispatch,
    onKey(key) {
      const f = form();
      if (!f) return;
      if (f.editingOther) {
        if (key.name === "return") {
          key.preventDefault();
          dispatch({ type: "enter" });
        }
        return; // everything else is typing in the Other line
      }
      key.preventDefault();
      if (key.name === "pageup" || key.name === "pagedown") {
        box?.scrollBy(key.name === "pageup" ? -1 : 1, "viewport");
      } else if (
        key.name === "up" ||
        key.name === "down" ||
        key.name === "left" ||
        key.name === "right"
      ) {
        dispatch({ type: key.name });
      } else if (key.name === "return") dispatch({ type: "enter" });
      else if (key.sequence === " ") dispatch({ type: "toggle" });
      else if (key.sequence === "x") dispatch({ type: "decline" });
      else if (/^[1-9]$/.test(key.sequence)) dispatch({ type: "digit", n: Number(key.sequence) });
    },
    attachOther(input) {
      otherInput = input;
      if (opts.focused()) input.focus();
    },
    attachBox(r) {
      box = r;
    },
  };
}
