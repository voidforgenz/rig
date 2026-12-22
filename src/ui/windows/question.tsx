/** The question window's body: the options, the Other line and the review step. */
import type { BoxRenderable, InputRenderable, ScrollBoxRenderable } from "@opentui/core";
import { createSignal, For, Show } from "solid-js";
import type { Question } from "../../state/events.ts";
import {
  answered,
  currentQuestion,
  type QuestionForm,
  reviewing,
  rowsOf,
} from "../../state/question-form.ts";
import { useDisplay } from "../redact-context.ts";
import { useHover } from "../theme/hover.ts";
import { Indent } from "../theme/indent.tsx";
import { MARK, NEST } from "../theme/spacing.ts";
import { Bold, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { KeyButton } from "./dock.tsx";

export function QuestionBody(props: {
  form: QuestionForm;
  onOtherInput(text: string): void;
  otherRef(input: InputRenderable): void;
  /** A click on row n (1-based), like its digit key. */
  onPick?(n: number): void;
  /** Clicks on the review step's Send and Decline buttons. */
  onSend?(): void;
  onDecline?(): void;
  /** Rows the question's text may take; a taller one scrolls, so the options always show. */
  height: number;
  scrollRef(box: ScrollBoxRenderable): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const q = () => currentQuestion(props.form);
  // The text's rows as laid out, wraps included; one until measured.
  const [measured, setMeasured] = createSignal(1);
  const overflows = () => measured() > props.height;
  let text: BoxRenderable | undefined;
  const picks = () => {
    const id = q()?.fieldId;
    return id === undefined ? [] : (props.form.picks[id] ?? []);
  };
  /** The Other text typed so far: it stays on its row after Enter closes the line. */
  const other = () => {
    const id = q()?.fieldId;
    return id === undefined ? "" : (props.form.other[id] ?? "");
  };
  return (
    <box flexDirection="column">
      <Show when={props.form.questions.length > 1}>
        <QuestionTabs form={props.form} />
      </Show>
      <Show when={reviewing(props.form)}>
        <QuestionReview
          form={props.form}
          onSend={() => props.onSend?.()}
          onDecline={() => props.onDecline?.()}
        />
      </Show>
      <Show when={q()}>
        {(question: () => NonNullable<ReturnType<typeof q>>) => (
          <box flexDirection="column" marginBottom={1}>
            <Indent>
              <scrollbox ref={props.scrollRef} height={Math.min(measured(), props.height)}>
                <box
                  ref={(box: BoxRenderable) => {
                    text = box;
                  }}
                  onSizeChange={() => text && setMeasured(text.height)}
                >
                  <text fg={t.fg}>
                    <Bold>{show(question().text)}</Bold>
                  </text>
                </box>
              </scrollbox>
              <Show when={overflows()}>
                <text fg={t.subtle}>{"pgup/pgdn scroll for the rest"}</text>
              </Show>
            </Indent>
            <box flexDirection="column" marginTop={1}>
              <For each={rowsOf(question())}>
                {(row, i) => {
                  const here = () => i() === props.form.cursor;
                  const hover = useHover();
                  const typed = () => (row.value === undefined ? other().trim() : "");
                  const box = () => {
                    if (!question().multiSelect) return "";
                    if (row.value === undefined) return typed() === "" ? "" : "[x] ";
                    return picks().includes(row.value) ? "[x] " : "[ ] ";
                  };
                  const label = () =>
                    typed() !== "" && !props.form.editingOther
                      ? `${row.label}: ${typed()}`
                      : row.label;
                  return (
                    <box flexDirection="column">
                      <text
                        wrapMode="none"
                        truncate
                        bg={here() ? t.sel : hover.hovered() ? t.hover : undefined}
                        onMouseDown={() => props.onPick?.(i() + 1)}
                        {...hover.handlers}
                      >
                        <Span fg={here() ? t.accent : t.subtle}>{here() ? "› " : "  "}</Span>
                        <Span
                          fg={here() ? t.fg : t.muted}
                        >{`${i() + 1}. ${box()}${show(label())}`}</Span>
                        <Show when={row.description}>
                          <Span fg={t.subtle}>{`  ${show(row.description ?? "")}`}</Span>
                        </Show>
                      </text>
                      <Show when={row.value === undefined && props.form.editingOther}>
                        <box flexDirection="row" paddingLeft={MARK + NEST}>
                          <input
                            ref={props.otherRef}
                            value={other()}
                            flexGrow={1}
                            placeholder="Type your answer"
                            placeholderColor={t.subtle}
                            textColor={t.fg}
                            focusedTextColor={t.fg}
                            backgroundColor={t.raised}
                            focusedBackgroundColor={t.raised}
                            cursorColor={t.accent}
                            onInput={(value: string) => props.onOtherInput(value)}
                          />
                        </box>
                      </Show>
                    </box>
                  );
                }}
              </For>
            </box>
          </box>
        )}
      </Show>
    </box>
  );
}

/** One row of tabs over a multi-question form: each header, ticked once answered, then Submit. */
function QuestionTabs(props: { form: QuestionForm }) {
  const t = useTheme();
  const { show } = useDisplay();
  const tabs = () => [
    ...props.form.questions.map((q) => ({
      label: `${answered(props.form, q) ? "✓ " : ""}${q.header}`,
    })),
    { label: "Submit" },
  ];
  return (
    <Indent>
      <text wrapMode="none" truncate marginBottom={1}>
        <For each={tabs()}>
          {(tab, i) => {
            const here = () => i() === props.form.index;
            return (
              <>
                <Show when={i() > 0}>
                  <Span>{"  "}</Span>
                </Show>
                <Show when={here()} fallback={<Span fg={t.muted}>{show(tab.label)}</Span>}>
                  <Bold fg={t.accent} bg={t.sel}>
                    {show(tab.label)}
                  </Bold>
                </Show>
              </>
            );
          }}
        </For>
      </text>
    </Indent>
  );
}

/** What a question will send: its picked labels and Other text, or nothing. */
function answerText(form: QuestionForm, q: Question): string {
  const labels = (form.picks[q.fieldId] ?? []).map(
    (v) => q.choices.find((c) => c.value === v)?.label ?? v,
  );
  const other = (form.other[q.fieldId] ?? "").trim();
  return [...labels, ...(other === "" ? [] : [other])].join(", ");
}

/**
 * The review step: each header with its answer in an even column, then Send and Decline as key
 * buttons (Enter alone was not obvious).
 */
function QuestionReview(props: { form: QuestionForm; onSend(): void; onDecline(): void }) {
  const t = useTheme();
  const { show } = useDisplay();
  const column = () =>
    Math.max(...props.form.questions.map((q) => Bun.stringWidth(show(q.header))));
  return (
    <Indent>
      <box flexDirection="column" marginBottom={1}>
        <For each={props.form.questions}>
          {(q) => {
            const answer = () => answerText(props.form, q);
            return (
              <text wrapMode="word">
                <Bold fg={t.fg}>{show(q.header)}</Bold>
                <Span fg={answer() === "" ? t.subtle : t.muted}>
                  {`${" ".repeat(column() - Bun.stringWidth(show(q.header)) + 2)}${answer() === "" ? "no answer" : show(answer())}`}
                </Span>
              </text>
            );
          }}
        </For>
      </box>
      <box flexDirection="row" marginBottom={1} flexWrap="wrap">
        <KeyButton
          keyLabel="↵"
          label="Send answers"
          primary
          fill={t.accent}
          onPick={props.onSend}
        />
        <KeyButton keyLabel="x" label="Decline" primary={false} onPick={props.onDecline} />
      </box>
    </Indent>
  );
}
