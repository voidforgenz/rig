import type { SyntaxStyle } from "@opentui/core";
import { createSignal } from "solid-js";
import type { SubagentEntry } from "../../state/subagents.ts";
import { elapsed } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { scrollbarStyle } from "../theme/scrollbar.ts";
import { GUTTER } from "../theme/spacing.ts";
import { Bold, Chip, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { toggled } from "../transcript/row-ids.ts";
import { TranscriptItems } from "../transcript/transcript.tsx";
import { agentName } from "./sections/agents.tsx";

/** A subagent's own transcript over the main column; Esc closes, up/down switch agents. */
export function Peek(props: {
  entry: SubagentEntry;
  position: string;
  syntax: SyntaxStyle;
  tick: number;
  motion: boolean;
  /** A click on a link in the subagent's text. */
  onOpenUrl?(url: string): void;
  now: number;
  expanded: boolean;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const e = () => props.entry;
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());
  const state = () =>
    e().status === "running"
      ? `running ${elapsed(props.now - e().startedAt)}`
      : `${e().status} ${elapsed((e().endedAt ?? props.now) - e().startedAt)}`;
  return (
    <box
      position="absolute"
      top={0}
      left={1}
      right={1}
      bottom={1}
      zIndex={10}
      backgroundColor={t.raised}
      flexDirection="column"
    >
      <box
        flexDirection="row"
        justifyContent="space-between"
        paddingLeft={GUTTER}
        paddingRight={GUTTER}
        flexShrink={0}
        backgroundColor={t.accentBand}
      >
        <text wrapMode="none" truncate>
          <Chip text="›" bg={t.accent} />
          <Span> </Span>
          <Bold fg={t.accent}>{"peek"}</Bold>
          <Span fg={t.fg}>{` · ${show(agentName(e()))}`}</Span>
          <Span fg={t.muted}>{e().title ? ` · ${show(e().title ?? "")}` : ""}</Span>
        </text>
        <text fg={t.subtle} flexShrink={0}>
          {`${props.position}  esc back`}
        </text>
      </box>
      <text fg={t.muted} paddingX={GUTTER} flexShrink={0}>
        {state()}
      </text>
      <scrollbox
        verticalScrollbarOptions={scrollbarStyle(t)}
        flexGrow={1}
        stickyScroll
        stickyStart="bottom"
        viewportCulling
        paddingX={GUTTER}
      >
        <TranscriptItems
          transcript={e().transcript}
          syntax={props.syntax}
          streaming={e().status === "running"}
          expanded={props.expanded}
          openRows={open()}
          onToggleRow={(key) => setOpen((keys) => toggled(keys, key))}
          tick={props.tick}
          motion={props.motion}
          now={props.now}
          onOpenUrl={props.onOpenUrl}
        />
      </scrollbox>
    </box>
  );
}
