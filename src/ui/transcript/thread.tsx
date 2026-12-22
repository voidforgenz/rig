/** The chat: its rows, the jump back to the latest one, and a subagent's peek on top. */
import type { ScrollBoxRenderable, SyntaxStyle } from "@opentui/core";
import { type Accessor, type ComponentProps, createSignal, type JSX, Show } from "solid-js";
import type { SubagentEntry } from "../../state/subagents.ts";
import type { ActiveSession } from "../model/active-session.ts";
import type { Frames } from "../model/frames.ts";
import type { OpenRows } from "../model/open-rows.ts";
import type { Peeking } from "../model/peeking.ts";
import { Peek } from "../panel/peek.tsx";
import { Bold } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { Transcript } from "./transcript.tsx";
import { isTyping } from "./typing.tsx";

type Rows = ComponentProps<typeof Transcript>;

export function Thread(
  props: Pick<
    Rows,
    "activity" | "arrivals" | "liftedKey" | "onOpenImage" | "onOpenUrl" | "unread"
  > & {
    active: ActiveSession;
    frames: Frames;
    openRows: OpenRows;
    peeking: Peeking;
    syntax: SyntaxStyle;
    motion: boolean;
    /** Every tool row open. */
    expanded: boolean;
    onBox(box: ScrollBoxRenderable): void;
    /** The start screen, over an empty thread. */
    children: JSX.Element;
  },
) {
  const t = useTheme();
  // The same objects for as long as the app runs.
  const { openRows, peeking } = props;
  const { view, busy } = props.active;
  const { tick, clock } = props.frames;
  let box: ScrollBoxRenderable | undefined;
  /** Scrolled up from its end: the jump back to the latest row shows. */
  const [away, setAway] = createSignal(false);
  return (
    <box flexDirection="column" flexGrow={1}>
      {props.children}
      <Transcript
        ref={(r) => {
          box = r;
          props.onBox(r);
        }}
        onAway={setAway}
        transcript={view().transcript()}
        syntax={props.syntax}
        streaming={busy()}
        typing={isTyping(view().transcript(), {
          busy: busy(),
          waiting: props.active.requests().length > 0,
          liftedKey: props.liftedKey,
        })}
        expanded={props.expanded}
        openRows={openRows.all()}
        onToggleRow={openRows.toggle}
        liftedKey={props.liftedKey}
        activity={props.activity}
        unread={props.unread}
        tick={tick()}
        motion={props.motion}
        arrivals={props.arrivals}
        now={clock()}
        onOpenImage={props.onOpenImage}
        onOpenUrl={props.onOpenUrl}
      />
      <Show when={away() && !peeking.entry()}>
        {/* Floats over the chat's bottom right corner, clear of its scrollbar. */}
        <box
          position="absolute"
          right={3}
          bottom={2}
          zIndex={5}
          paddingX={1}
          backgroundColor={t.raised}
          onMouseDown={() => {
            box?.scrollTo(Number.POSITIVE_INFINITY);
            setAway(false);
          }}
        >
          <text wrapMode="none">
            <Bold fg={t.accent}>{"↓ latest"}</Bold>
          </text>
        </box>
      </Show>
      <Show when={peeking.entry()}>
        {(entry: Accessor<SubagentEntry>) => (
          <Peek
            entry={entry()}
            position={peeking.position()}
            syntax={props.syntax}
            tick={tick()}
            motion={props.motion}
            now={clock()}
            expanded={props.expanded}
            onOpenUrl={props.onOpenUrl}
          />
        )}
      </Show>
    </box>
  );
}
