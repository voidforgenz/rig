import { Show } from "solid-js";
import { elapsed, spinnerFrame } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { Shimmer, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import type { Activity } from "./liveness.ts";
import { shownParts } from "./tool-label.ts";

/** Cells `ActivitySpans` takes: the spinner, the verb and time, and the quiet marker. */
export function activityWidth(a: Activity): number {
  const quiet = a.quiet ? ` · quiet ${elapsed(a.quiet.ms)}`.length : 0;
  return `${spinnerFrame(0)} ${a.verb} · ${elapsed(a.elapsedMs)}`.length + quiet;
}

/** Inline spans for the footer line while a turn runs: what it is doing, how long, and if it's quiet. */
export function ActivitySpans(props: Activity & { frame: number; motion: boolean }) {
  const t = useTheme();
  const display = useDisplay();
  /** A running tool's label takes the tool rows' rule: a shell command or query keeps its first word. */
  const verb = () => {
    const r = props.running;
    if (!r) return display.show(props.verb);
    return `running ${shownParts({ name: r.label }, r.command, display).name}`;
  };
  return (
    <>
      <Span fg={t.accent}>{spinnerFrame(props.frame)}</Span>
      <Span fg={t.muted}> </Span>
      <Shimmer text={verb()} frame={props.frame} motion={props.motion} base={t.muted} hi={t.fg} />
      <Span fg={t.subtle}>{` · ${elapsed(props.elapsedMs)}`}</Span>
      <Show when={props.quiet}>
        {(quiet: () => NonNullable<Activity["quiet"]>) => (
          <Span fg={quiet().level === "warn" ? t.warn : t.muted}>
            {` · quiet ${elapsed(quiet().ms)}`}
          </Span>
        )}
      </Show>
    </>
  );
}
