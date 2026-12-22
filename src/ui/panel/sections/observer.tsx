/** OBSERVER: the local model's summary of the session. */

import { Show } from "solid-js";
import { displayNames } from "../../../runner/model-id.ts";
import type { RunnerState } from "../../../runner/runner.ts";
import type { ObserverState } from "../../../state/observer.ts";
import { clip, durationLabel, elapsed } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { Indent } from "../../theme/indent.tsx";
import { MARK } from "../../theme/spacing.ts";
import { useTheme } from "../../theme/theme-context.ts";
import type { PanelProps } from "../props.ts";
import { EmptyState } from "../rows.tsx";
import type { PanelSection, SectionProps } from "../section.ts";

/** Shown until the first overview. */
export const OBSERVER_CAPTION = "the observer's overview lands here";

/** Rows the observer overview wraps to. */
const OVERVIEW_ROWS = 4;

/**
 * The observer section's key: the runner's phase while it isn't ready
 * ("downloading Qwen3-Coder 34%", "starting", "stopped: <reason>"), then paused, then retrying
 * (the last overview stays), else the model's display name and the last run's age. The runner's
 * `ready` state holds the server key, so only its phase is read here.
 */
export function observerBand(
  o: ObserverState,
  now: number,
  runner?: RunnerState,
  runnerSince?: number,
  /** Cells the band has; the text is clipped before its elapsed suffix is. */
  room = Number.POSITIVE_INFINITY,
  /** Masks the text parts before they are clipped, so a cut word can't leak its prefix. */
  show: (text: string) => string = (text) => text,
): string {
  const since = runnerSince === undefined ? undefined : durationLabel(now - runnerSince);
  const fit = (text: string, suffix: string) =>
    `${clip(text, Math.max(1, room - suffix.length))}${suffix}`;
  const age = since ? ` · ${since}` : "";
  if (runner?.phase === "downloading") {
    return fit(`downloading ${show(runner.what)} ${runner.percent}%`, age);
  }
  if (runner?.phase === "starting") return fit("starting", age);
  if (runner?.phase === "stopped") return fit(`stopped: ${show(runner.reason)}`, "");
  if (o.status === "paused" || o.status === "retrying") return o.status;
  if (o.updatedAt !== undefined && o.model) {
    return fit(
      show(displayNames([o.model]).get(o.model) ?? o.model),
      ` · ${elapsed(now - o.updatedAt)}`,
    );
  }
  return "waiting";
}

const overviewOf = (panel: PanelProps) => panel.observer.overview?.trim() ?? "";
const isOff = (panel: PanelProps) => overviewOf(panel) === "" && panel.runner === undefined;

function Body(props: SectionProps) {
  const t = useTheme();
  const { show } = useDisplay();
  const overview = () => overviewOf(props.panel);
  return (
    <Show
      when={overview() !== ""}
      fallback={
        <Show
          when={props.panel.observerNote}
          fallback={
            <EmptyState
              inner={props.inner}
              caption={isOff(props.panel) ? "observer off" : OBSERVER_CAPTION}
            />
          }
        >
          <Indent>
            <text wrapMode="word" fg={t.subtle}>
              {props.panel.observerNote}
            </text>
          </Indent>
        </Show>
      }
    >
      <Indent>
        <box maxHeight={OVERVIEW_ROWS} overflow="hidden">
          <text wrapMode="word" fg={props.panel.observer.status === "online" ? t.fg : t.muted}>
            {show(overview())}
          </text>
        </box>
      </Indent>
    </Show>
  );
}

export const observerSection: PanelSection = {
  name: "observer",
  owner: "rig",
  quiet: (panel) => overviewOf(panel) === "",
  keys: (panel, { show, inner }) =>
    isOff(panel) ? undefined : [{ text: panel.observerBand(inner - 10 - MARK, show) }],
  Body,
};
