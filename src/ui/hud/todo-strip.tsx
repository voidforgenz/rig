import { For } from "solid-js";
import type { BuildInfo } from "../../platform/build-info.ts";
import { VERSION } from "../../platform/version.ts";
import {
  type PlanEntry,
  STAGE_LABELS,
  STAGES,
  type Stage,
  type StageState,
  stageStates,
} from "../../state/stages.ts";
import { MONTHS } from "../../text/format.ts";
import { GUTTER } from "../theme/spacing.ts";
import { Bold, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

/** The fewest columns the strip draws five stages in: a four-letter label and a gap each, and its padding. */
export const STRIP_MIN = 26;

/** Labels for columns too narrow for the full ones. */
const SHORT: Record<Stage, string> = {
  design: "DSGN",
  architecture: "ARCH",
  quality: "QUAL",
  testing: "TEST",
  performance: "PERF",
};
/** The widest a stage's column gets, so a wide terminal keeps the five together. */
const COL_MAX = 12;
/** Cells of the longest full label with its mark (`QUALITY ✓`), and of a short one (`DSGN ✓`). */
const FULL_CELLS = 9;
const SHORT_CELLS = 6;
const MARKS: Record<StageState, string> = { done: "✓", current: "▸", pending: "○", none: "·" };

/** The fewest blank cells between two items of the version line. */
const ITEM_GAP = 3;

interface Item {
  lead: string;
  value: string;
  strong?: boolean;
}

/** Rig's version, its commit and Claude Code's version, as many from the left as fit in `width`. */
function versionItems(build: BuildInfo | undefined, width: number): Item[] {
  const items: Item[] = [{ lead: "RIG ", value: `v${VERSION}`, strong: true }];
  if (build?.commit) {
    const [, month, day] = build.commit.date.split("-").map(Number);
    const date = `${day} ${MONTHS[(month ?? 1) - 1]}`;
    items.push({ lead: build.commit.hash, value: ` · ${date}` });
  }
  if (build?.claude) items.push({ lead: "CLAUDE CODE ", value: build.claude });
  const cells = () =>
    items.reduce((n, i) => n + i.lead.length + i.value.length, ITEM_GAP * (items.length - 1));
  while (items.length > 1 && cells() > width) items.pop();
  return items;
}

/**
 * The round's five stages with their marks and a gauge bar per stage, on rows 1 and 2 of a four-row
 * block, and what Rig is running on row 4, level with the base of the HUD's digits. The labels sit level with the HUD's column headers. With
 * no plan every stage waits.
 */
export function TodoStrip(props: {
  tasks: PlanEntry[];
  width: number;
  /** Stages the tab's earlier sessions finished. */
  carried?: readonly Stage[];
  build?: BuildInfo | undefined;
}) {
  const t = useTheme();
  const empty = () => props.tasks.length === 0;
  /** No plan and nothing carried: every stage waits. */
  const blank = () => empty() && (props.carried?.length ?? 0) === 0;
  const states = () => stageStates(props.tasks, props.carried);
  const col = () => Math.min(COL_MAX, Math.max(1, Math.floor((props.width - 1) / STAGES.length)));
  const mark = (stage: Stage) => (blank() ? MARKS.pending : MARKS[states()[stage]]);
  /** One form for all five: full labels and marks, else short labels and marks, else short labels alone. */
  const label = (stage: Stage) => {
    if (col() > FULL_CELLS) return `${STAGE_LABELS[stage]} ${mark(stage)}`;
    return col() > SHORT_CELLS ? `${SHORT[stage]} ${mark(stage)}` : SHORT[stage];
  };
  const labelFg = (stage: Stage) => {
    if (blank()) return t.muted;
    const state = states()[stage];
    return state === "done" || state === "current"
      ? t.claude
      : state === "pending"
        ? t.muted
        : t.info;
  };
  const barFg = (stage: Stage) => {
    if (blank()) return t.border;
    const state = states()[stage];
    return state === "done" || state === "current"
      ? t.claude
      : state === "none"
        ? t.info
        : t.border;
  };
  /** The five columns' width; the strip sits against the right edge, its rows lined up. */
  const span = () => col() * STAGES.length;
  /** The version line ends with the last bar, not with the blank cell after it. */
  const line = () => span() - 1;
  const shownItems = () => versionItems(props.build, line());
  return (
    <box
      flexDirection="row"
      justifyContent="flex-end"
      flexGrow={1}
      flexShrink={1}
      overflow="hidden"
      paddingLeft={GUTTER}
      paddingRight={GUTTER}
    >
      <box flexDirection="column" width={span()} flexShrink={1} overflow="hidden">
        <text wrapMode="none" height={1}>
          <For each={STAGES}>
            {(stage) =>
              !blank() && states()[stage] === "current" ? (
                <Bold fg={labelFg(stage)}>{label(stage).padEnd(col())}</Bold>
              ) : (
                <Span fg={labelFg(stage)}>{label(stage).padEnd(col())}</Span>
              )
            }
          </For>
        </text>
        <text wrapMode="none" height={1}>
          <For each={STAGES}>
            {(stage) => (
              <Span
                fg={barFg(stage)}
              >{`${(blank() || states()[stage] === "pending" ? "░" : "█").repeat(col() - 1)} `}</Span>
            )}
          </For>
        </text>
        <box flexDirection="row" justifyContent="space-between" width={line()} marginTop={1}>
          <For each={shownItems()}>
            {(item) => (
              <text wrapMode="none" height={1}>
                <Span fg={t.muted}>{item.lead}</Span>
                {item.strong ? (
                  <Bold fg={t.fg}>{item.value}</Bold>
                ) : (
                  <Span fg={t.subtle}>{item.value}</Span>
                )}
              </text>
            )}
          </For>
        </box>
      </box>
    </box>
  );
}
