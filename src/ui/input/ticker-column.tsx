/** The left column: the running thought, the tools as they run, and the project's tool count. */
import type { BoxRenderable } from "@opentui/core";
import { type Accessor, type JSX, Show } from "solid-js";
import { clampTickerWidth } from "../../persist/layout.ts";
import type { ActiveSession } from "../model/active-session.ts";
import type { LayoutModel } from "../model/layout.ts";
import type { ProjectScore } from "../model/score.ts";
import { ResizeEdge } from "../panel/resize-edge.tsx";
import { GUTTER } from "../theme/spacing.ts";
import { useTheme } from "../theme/theme-context.ts";
import { liveThought, Thinking } from "../transcript/thinking.tsx";
import { TickerFoot } from "./feet.tsx";
import { Ticker } from "./ticker.tsx";

export function TickerColumn(props: {
  active: ActiveSession;
  layout: LayoutModel;
  score: ProjectScore;
  tick: Accessor<number>;
  motion: boolean;
  /** Rows the column has. */
  height: number;
  onHeight(rows: number): void;
  /** The YOUR MOVE tray, drawn at the bottom. */
  tray: JSX.Element;
  light: ReturnType<typeof useTheme>["fg"];
}) {
  const t = useTheme();
  // The same objects for as long as the app runs.
  const { layout, score, tick } = props;
  const { view, busy } = props.active;
  let box: BoxRenderable | undefined;
  return (
    <box
      ref={(r) => {
        box = r;
      }}
      onSizeChange={() => box && props.onHeight(box.height)}
      width={layout.tickerCols()}
      flexShrink={0}
      flexDirection="row"
      backgroundColor={t.sunken}
    >
      <box
        width={layout.tickerWidth()}
        flexShrink={0}
        paddingLeft={GUTTER}
        paddingRight={GUTTER}
        overflow="hidden"
      >
        <Ticker
          width={layout.tickerWidth()}
          transcript={view().transcript()}
          tick={tick()}
          height={props.height}
          motion={props.motion}
          tray={props.tray}
          saved={score.lastTools()}
          thinking={
            <Show when={liveThought(view().transcript(), busy())}>
              {(thought: Accessor<NonNullable<ReturnType<typeof liveThought>>>) => (
                <Thinking
                  text={thought().text}
                  live={thought().live}
                  width={layout.tickerWidth() - 2 * GUTTER}
                  tick={tick()}
                />
              )}
            </Show>
          }
          foot={
            <TickerFoot
              tools={score.tools.shown()}
              failed={score.failedTools()}
              flashing={score.tools.flashing()}
              width={layout.tickerWidth() - 2 * GUTTER}
              light={props.light}
            />
          }
        />
      </box>
      <ResizeEdge
        side="right"
        width={layout.tickerWidth()}
        clamp={clampTickerWidth}
        onResize={layout.setTickerWidth}
        onResizeEnd={layout.save}
      />
    </box>
  );
}
