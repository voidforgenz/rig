/** What Claude asked for, once it has no tool row to show on, and the answer. */

import { type Accessor, Show } from "solid-js";
import { isShell } from "../../../detectors/tools.ts";
import { useDisplay } from "../../redact-context.ts";
import { Span } from "../../theme/span.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import { LineRow } from "../line-row.tsx";
import type { PermissionItem } from "../permissions.ts";
import { type RowProps, runningFor } from "../row.ts";
import { oneLine } from "../tool-label.ts";

export function answerLabel(answer: string): string {
  return answer === "unanswered" ? "no answer recorded" : answer;
}

export function PermissionRow(props: RowProps<"permission">) {
  const t = useTheme();
  const { show, command } = useDisplay();
  const waiting = () => {
    const label = runningFor(props, props.item.key);
    return `${props.item.isPlanApproval ? "waiting for plan approval" : "waiting for you"}${label ? ` · ${label}` : ""}`;
  };
  return (
    <LineRow glyph={{ char: "·", fg: t.subtle }}>
      <text wrapMode="none" truncate>
        <Span fg={t.fg}>
          {`${isShell(props.item) ? command(oneLine(props.item.title)) : show(oneLine(props.item.title))} `}
        </Span>
        <Show when={props.item.outcome} fallback={<Span fg={t.warn}>{waiting()}</Span>}>
          {(o: Accessor<NonNullable<PermissionItem["outcome"]>>) => (
            <Span fg={o().allowed ? t.ok : t.danger}>
              {`${o().allowed ? "✓" : "✗"} ${show(o().label)}`}
            </Span>
          )}
        </Show>
      </text>
    </LineRow>
  );
}

export function QuestionRow(props: RowProps<"question">) {
  const t = useTheme();
  const { show } = useDisplay();
  return (
    <LineRow glyph={{ char: "·", fg: t.subtle }}>
      <text wrapMode="none" truncate>
        <Span fg={t.muted}>{"Ask "}</Span>
        <Span fg={t.fg}>{`${show(props.item.message)} `}</Span>
        <Span fg={props.item.answer ? t.muted : t.accent}>
          {props.item.answer
            ? answerLabel(props.item.answer as string)
            : `waiting for you${runningFor(props, props.item.key) ? ` · ${runningFor(props, props.item.key)}` : ""}`}
        </Span>
      </text>
    </LineRow>
  );
}
