/** AGENTS: Claude's subagents, running and just finished. */

import { For, Show } from "solid-js";
import type { SubagentEntry } from "../../../state/subagents.ts";
import { clip, durationLabel, elapsed, pad, spinnerFrame } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { lane } from "../../theme/motion.ts";
import { MARK } from "../../theme/spacing.ts";
import { Shimmer, Span } from "../../theme/span.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import { oneLine, shownLabel } from "../../transcript/tool-label.ts";
import type { PanelProps } from "../props.ts";
import type { PanelSection, SectionProps } from "../section.ts";

/** Subagents shown at once, newest; the rest are counted. */
const AGENT_ROWS = 5;

/** How long a finished subagent keeps its row after it ends. */
export const AGENT_LINGER_MS = 30_000;

/**
 * Which subagents take rows: running ones, finished ones for AGENT_LINGER_MS after they end, and
 * failed ones until the next prompt. The rest are hidden and only counted.
 */
export function shownAgents(
  entries: readonly SubagentEntry[],
  now: number,
  lastPromptAt: number | undefined,
): { shown: SubagentEntry[]; hidden: SubagentEntry[] } {
  const shown: SubagentEntry[] = [];
  const hidden: SubagentEntry[] = [];
  for (const e of entries) {
    const ended = e.endedAt;
    const gone =
      ended === undefined || e.status === "running"
        ? false
        : e.status === "failed"
          ? lastPromptAt !== undefined && lastPromptAt > ended
          : now - ended >= AGENT_LINGER_MS;
    (gone ? hidden : shown).push(e);
  }
  return { shown, hidden };
}

export function agentName(entry: SubagentEntry): string {
  return entry.agentType ?? entry.title ?? "agent";
}

const agentsOf = ({ subagents }: PanelProps): SubagentEntry[] =>
  subagents.order.flatMap((id) => subagents.byId[id] ?? []);

const count = (panel: PanelProps, status: SubagentEntry["status"]) =>
  agentsOf(panel).filter((e) => e.status === status).length;

/** Cells in an agent's lane. */
const LANE_CELLS = 10;

function AgentRow(props: {
  inner: number;
  entry: SubagentEntry;
  summary?: string;
  tick: number;
  motion: boolean;
  now: number;
}) {
  const t = useTheme();
  const display = useDisplay();
  const e = () => props.entry;
  const ms = () => (e().endedAt ?? props.now) - e().startedAt;
  const running = () => e().status === "running";
  const glyph = () =>
    running()
      ? { char: spinnerFrame(props.tick), fg: t.accent }
      : e().status === "done"
        ? { char: "✓", fg: t.ok }
        : { char: "✗", fg: t.danger };
  const time = () =>
    running() ? elapsed(ms()) : [e().status, durationLabel(ms())].join(" ").trim();
  const cells = () => {
    if (e().status === "failed") return Array.from({ length: LANE_CELLS }, () => "failed" as const);
    return lane(props.tick, LANE_CELLS, e().status === "done", props.motion);
  };
  /** The latest tool's title: a shell command or query goes through the same masks as the thread. */
  const lastTool = () => {
    const title = oneLine(e().lastToolTitle ?? "");
    if (!display.active()) return title;
    const id = e().lastToolCallId;
    const item = e().transcript.items.findLast(
      (i) =>
        i.kind === "tool" && (id === undefined ? oneLine(i.title) === title : i.toolCallId === id),
    );
    return item?.kind === "tool" ? shownLabel(item, display).name : display.command(title);
  };
  const color = { lit: t.accent, track: t.border, done: t.ok, failed: t.danger };
  // The observer's summary once there is one, else the latest tool title.
  const summary = () =>
    clip(
      props.summary !== undefined
        ? display.show(props.summary)
        : e().lastToolTitle !== undefined
          ? lastTool()
          : display.show(e().title ?? ""),
      Math.max(0, props.inner - 3 - time().length),
    );
  return (
    <box flexDirection="column">
      <text wrapMode="none">
        <Span fg={glyph().fg}>{`${glyph().char} `}</Span>
        <Span fg={t.fg}>{pad(clip(display.show(agentName(e())), 9), 10)}</Span>
        <For each={cells()}>{(cell) => <Span fg={color[cell]}>▰</Span>}</For>
      </text>
      <Show when={summary() || time()}>
        <text wrapMode="none">
          <Span fg={t.muted}>{"  "}</Span>
          <Show when={running()} fallback={<Span fg={t.muted}>{summary()}</Span>}>
            <Shimmer
              text={summary()}
              frame={props.tick}
              motion={props.motion}
              base={t.muted}
              hi={t.fg}
            />
          </Show>
          <Span fg={t.muted}>
            {" ".repeat(Math.max(1, props.inner - 2 - summary().length - time().length))}
          </Span>
          <Span fg={t.subtle}>{time()}</Span>
        </text>
      </Show>
    </box>
  );
}

function Body(props: SectionProps) {
  const t = useTheme();
  const agents = () => agentsOf(props.panel);
  const split = () => shownAgents(agents(), props.panel.now, props.panel.lastPromptAt);
  return (
    <>
      <For each={split().shown.slice(-AGENT_ROWS)}>
        {(entry) => (
          <AgentRow
            inner={props.inner + MARK}
            entry={entry}
            summary={props.panel.observer.summaries[entry.sessionId]}
            tick={props.panel.tick}
            motion={props.panel.motion ?? false}
            now={props.panel.now}
          />
        )}
      </For>
      <Show when={split().shown.length > AGENT_ROWS}>
        <text fg={t.subtle}>{`  + ${split().shown.length - AGENT_ROWS} more`}</text>
      </Show>
      <Show when={split().hidden.length > 0}>
        <text wrapMode="none">
          <Span fg={t.ok}>✓ </Span>
          <Span fg={t.muted}>{`${split().hidden.length} done this session`}</Span>
        </text>
      </Show>
    </>
  );
}

export const agentsSection: PanelSection = {
  name: "agents",
  owner: "claude",
  empty: "subagents run in these lanes",
  quiet: (panel) => agentsOf(panel).length === 0,
  tone: (panel) => (count(panel, "running") > 0 ? "accent" : "muted"),
  keys(panel, { t }) {
    const all = agentsOf(panel).length;
    if (all === 0) return undefined;
    const running = count(panel, "running");
    const done = count(panel, "done");
    if (running === 0) return [{ text: `${all} done` }];
    return [
      { text: `${running} running`, fg: t.accent },
      ...(done ? [{ text: ` · ${done} done` }] : []),
    ];
  },
  Body,
};
