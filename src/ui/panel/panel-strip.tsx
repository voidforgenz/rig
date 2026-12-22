import { Show } from "solid-js";
import { spinnerFrame } from "../../text/format.ts";
import { CONTEXT_WARN_PERCENT } from "../hud/hud.tsx";
import { GUTTER } from "../theme/spacing.ts";
import { Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import type { PanelProps } from "./props.ts";

/** The collapsed panel: one line with the counts that matter, and the key to open it. */
export function PanelStrip(props: PanelProps & { open: boolean }) {
  const t = useTheme();
  const running = () =>
    props.subagents.order.filter((id) => props.subagents.byId[id]?.status === "running").length;
  const permissions = () => props.waiting.filter((r) => r.request.kind === "permission").length;
  return (
    <box
      flexDirection="row"
      justifyContent="space-between"
      paddingX={GUTTER}
      flexShrink={0}
      backgroundColor={t.raised}
    >
      <text wrapMode="none" truncate>
        <Show when={running() > 0}>
          <Span fg={t.accent}>{`${spinnerFrame(props.tick)} ${running()} running  `}</Span>
        </Show>
        <Span fg={(props.context.percent ?? 0) >= CONTEXT_WARN_PERCENT ? t.danger : t.muted}>
          {props.context.percent === undefined
            ? "ctx -"
            : `ctx ${Math.round(props.context.percent)}%`}
        </Span>
        <Show when={permissions() > 0}>
          <Span fg={t.warn}>{`  ! ${permissions()} perm`}</Span>
        </Show>
      </text>
      <text fg={t.subtle} flexShrink={0}>
        {props.open ? "ctrl+p hide" : "ctrl+p panel"}
      </text>
    </box>
  );
}
