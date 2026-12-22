import type { BoxRenderable } from "@opentui/core";
import { createSignal, Show } from "solid-js";
import type { ToolGroup } from "../../state/tool-groups.ts";
import { clip, durationLabel, spinnerFrame } from "../../text/format.ts";
import { GUTTER, MARK } from "../theme/spacing.ts";
import { Shimmer, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { LineRow } from "./line-row.tsx";
import { plural } from "./row.ts";

/** Before the row has a measured width, and the least room worth giving the labels. */
const MIN_GROUP_ROW = 40;

const MIN_GROUP_LABELS = 8;

/** A folded group: `▸ 4 steps  git push · Linear · notes.md      12s`, spinner and live clock while it runs. */
export function GroupRow(props: {
  group: ToolGroup;
  /** The folded tools' names, in order; repeats are shown once. */
  labels: string[];
  /** The running tool's name, when one is. */
  current?: string | undefined;
  /** Its tools are showing under it; a click folds them again. */
  open?: boolean;
  tick: number;
  motion: boolean;
  now: number;
  onOpen(): void;
}) {
  const t = useTheme();
  const [width, setWidth] = createSignal(0);
  let box: BoxRenderable | undefined;
  const length = () => {
    const { startedAt, endedAt, running } = props.group;
    if (startedAt === undefined) return undefined;
    if (running) return durationLabel(props.now - startedAt);
    return endedAt === undefined ? undefined : durationLabel(endedAt - startedAt);
  };
  const steps = () => plural(props.labels.length, "step");
  const spinner = () => (props.group.running ? ` ${spinnerFrame(props.tick)}` : "");
  /** What is left of the row once the timeline columns, count, spinner and duration have their room. */
  const room = () => {
    const taken =
      2 * GUTTER +
      MARK +
      steps().length +
      2 +
      spinner().length +
      (length() ? (length() ?? "").length + 1 : 0);
    return Math.max(MIN_GROUP_LABELS, (width() > 0 ? width() : MIN_GROUP_ROW) - taken);
  };
  const live = () => props.group.running && props.current !== undefined;
  const names = () =>
    clip(live() ? (props.current ?? "") : [...new Set(props.labels)].join(" · "), room());
  return (
    <box
      ref={(b: BoxRenderable) => {
        box = b;
        setWidth(b.width);
      }}
      onSizeChange={() => box && setWidth(box.width)}
      onMouseDown={() => props.onOpen()}
    >
      <LineRow glyph={{ char: props.open ? "▾" : "▸", fg: t.subtle }}>
        <box flexDirection="row">
          <text wrapMode="none" truncate flexGrow={1} flexShrink={1}>
            <Span fg={t.muted}>{steps()}</Span>
            <Show when={live()} fallback={<Span fg={t.subtle}>{`  ${names()}`}</Span>}>
              <Span fg={t.subtle}>{"  "}</Span>
              <Shimmer
                text={names()}
                frame={props.tick}
                motion={props.motion}
                base={t.muted}
                hi={t.fg}
              />
            </Show>
            <Span fg={t.accent}>{spinner()}</Span>
          </text>
          <text wrapMode="none" flexShrink={0} fg={t.subtle}>
            {length() ? ` ${length()}` : ""}
          </text>
        </box>
      </LineRow>
    </box>
  );
}
