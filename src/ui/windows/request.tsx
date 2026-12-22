/** What the agent waits on: a permission, a plan or a question, docked while no window is open. */
import type { KeyEvent, ScrollBoxRenderable, SyntaxStyle } from "@opentui/core";
import { type Accessor, type JSX, Show } from "solid-js";
import { type QuestionForm, reviewing } from "../../state/question-form.ts";
import type { TranscriptItem } from "../../state/transcript.ts";
import type { WaitingRequest } from "../../state/waiting.ts";
import type { Frames } from "../model/frames.ts";
import type { QuestionModel } from "../model/question.ts";
import type { Shell } from "../shell.ts";
import { optionKeys, RequestWindow } from "./dock.tsx";
import { PlanBody } from "./plan.tsx";
import { QuestionBody } from "./question.tsx";

type Permission = Extract<TranscriptItem, { kind: "permission" }>;

export interface RequestDock {
  view(): JSX.Element;
  onKey(key: KeyEvent): void;
}

export function createRequestDock(opts: {
  shell: Shell;
  question: QuestionModel;
  frames: Frames;
  motion: boolean;
  syntax: SyntaxStyle;
}): RequestDock {
  const { question, frames, motion, syntax } = opts;
  const { actions, active, docked, bodyRows } = opts.shell;
  let planBox: ScrollBoxRenderable | undefined;

  const plan = () => {
    const item = active.requestItem();
    return item?.kind === "permission" && item.isPlanApproval ? item : undefined;
  };
  const questionStep = () => {
    const f = question.form();
    if (!f) return undefined;
    const review = reviewing(f);
    const tabs = f.questions.length > 1;
    const step = tabs ? `${f.index + 1} of ${f.questions.length}` : undefined;
    return {
      header: review ? "review" : (f.questions[f.index]?.header ?? ""),
      tabs,
      review,
      position: review ? "review" : step,
    };
  };
  const permissionKey = (key: KeyEvent, item: Permission) => {
    if (item.isPlanApproval && (key.name === "up" || key.name === "down")) {
      planBox?.scrollBy(key.name === "up" ? -1 : 1);
      return;
    }
    const keys = item.isPlanApproval
      ? item.options.map((_, i) => String(i + 1))
      : optionKeys(item.options);
    const chosen = item.options[keys.indexOf(key.sequence)];
    if (chosen) actions.respondPermission(item.toolCallId, chosen.optionId);
  };

  return {
    onKey(key) {
      const item = active.requestItem();
      if (item?.kind === "question") return question.onKey(key);
      key.preventDefault();
      if (item?.kind === "permission") permissionKey(key, item);
    },
    view: () => (
      <Show when={active.firstRequest()}>
        {(request: Accessor<WaitingRequest>) => (
          <RequestWindow
            request={request()}
            total={active.requests().length}
            item={active.requestItem()}
            focused={docked.focused()}
            frame={frames.tick()}
            motion={motion}
            onFocus={docked.focus}
            onPick={(optionId) => actions.respondPermission(request().toolCallId, optionId)}
            questionStep={questionStep()}
          >
            <Show when={question.form()}>
              {(form: Accessor<QuestionForm>) => (
                <QuestionBody
                  form={form()}
                  onPick={(n) => {
                    docked.focus();
                    question.dispatch({ type: "digit", n });
                  }}
                  onSend={() => question.dispatch({ type: "enter" })}
                  onDecline={() => question.dispatch({ type: "decline" })}
                  otherRef={question.attachOther}
                  onOtherInput={(text) => question.dispatch({ type: "otherText", text })}
                  height={bodyRows()}
                  scrollRef={question.attachBox}
                />
              )}
            </Show>
            <Show when={plan()}>
              {(item: Accessor<Permission>) => (
                <PlanBody
                  item={item()}
                  onPick={(optionId) => actions.respondPermission(item().toolCallId, optionId)}
                  syntax={syntax}
                  height={bodyRows()}
                  scrollRef={(r) => {
                    planBox = r;
                  }}
                />
              )}
            </Show>
          </RequestWindow>
        )}
      </Show>
    ),
  };
}
