import { Show } from "solid-js";
import { durationLabel, spinnerFrame } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { useHover } from "../../theme/hover.ts";
import { NEST } from "../../theme/spacing.ts";
import { Span } from "../../theme/span.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import { LineRow } from "../line-row.tsx";
import type { RowProps } from "../row.ts";

export function ThoughtRow(props: RowProps<"thought">) {
  const t = useTheme();
  const { show } = useDisplay();
  const span = () => props.transcript.times[props.item.key];
  // Streaming only while its span is open and the turn runs; restored rows have no span.
  const live = () => span() !== undefined && span()?.endedAt === undefined && props.streaming;
  const length = () => {
    const s = span();
    return s === undefined || (s.endedAt === undefined && !live())
      ? undefined
      : durationLabel((s.endedAt ?? props.now) - s.startedAt);
  };
  const hover = useHover();
  const openable = () => show(props.item.text).trim() !== "";
  const open = () => props.expanded || props.openRows.has(props.item.key);
  return (
    <LineRow glyph={{ char: open() && openable() ? "▾" : "▸", fg: t.subtle }}>
      <box
        backgroundColor={openable() && hover.hovered() ? t.hover : undefined}
        onMouseDown={() => openable() && props.onToggleRow?.(props.item.key)}
        {...hover.handlers}
      >
        <text wrapMode="none" truncate>
          <Span fg={t.subtle}>{live() ? "thinking" : "thought"}</Span>
          <Show when={live()}>
            <Span fg={t.accent}>{` ${spinnerFrame(props.tick)}`}</Span>
          </Show>
          <Span fg={t.subtle}>
            {length() ? (live() ? ` ${length()}` : ` for ${length()}`) : ""}
          </Span>
        </text>
      </box>
      <Show when={open() && openable()}>
        <text fg={t.muted} paddingLeft={NEST}>
          {show(props.item.text)}
        </text>
      </Show>
    </LineRow>
  );
}
