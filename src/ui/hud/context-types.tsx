import { For } from "solid-js";
import type { ContextGroup, ContextReport } from "../../state/context-report.ts";
import { compactTokens } from "../../text/format.ts";
import { GUTTER } from "../theme/spacing.ts";
import { Bold, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

/** Cells in each type's bar. */
export const TYPE_BAR = 8;
/** A cell: the label (6), a space, the bar, a space and the count (4). */
const LABEL = 6;
const COUNT = 4;
const TYPE_CELL = LABEL + 1 + TYPE_BAR + 1 + COUNT;
/** Cells between the two grid columns. */
const TYPE_GAP = 2;

/** The grid, column by column: each column's groups top to bottom and the label drawn for them. */
const GRID: ReadonlyArray<ReadonlyArray<{ group: ContextGroup; label: string }>> = [
  [
    { group: "messages", label: "msgs" },
    { group: "system", label: "system" },
    { group: "tools", label: "tools" },
  ],
  [
    { group: "memory", label: "memory" },
    { group: "skills", label: "skills" },
    { group: "buffer", label: "buffer" },
  ],
];

/**
 * Each group's colour, shared by its grid bar and its part of the TOKENS bar, so the grid is that
 * bar's legend. `danger` stays for near-limit.
 */
export const TYPE_TONE: Record<
  ContextGroup,
  "you" | "info" | "tool" | "claude" | "orange" | "subtle"
> = {
  messages: "you",
  system: "info",
  tools: "tool",
  memory: "claude",
  skills: "orange",
  buffer: "subtle",
};

/**
 * The TOKENS bar's `cells` split over the groups in grid order: each group's share, at least one
 * cell for any group with tokens, the floor paid for by the biggest; with fewer cells than groups
 * only the biggest are kept; empty when all are zero.
 */
export function typeSplit(
  groups: ContextReport["groups"],
  cells: number,
): Array<{ group: ContextGroup; cells: number }> {
  const total = shownTotal(groups);
  if (total <= 0 || cells <= 0) return [];
  const present = GRID.flat().filter(({ group }) => (groups[group] || 0) > 0);
  // More groups than cells: the biggest keep one cell each.
  const kept = new Set(
    [...present]
      .sort((a, b) => (groups[b.group] || 0) - (groups[a.group] || 0))
      .slice(0, cells)
      .map((g) => g.group),
  );
  const runs = present
    .filter(({ group }) => kept.has(group))
    .map(({ group }) => {
      const ideal = ((groups[group] || 0) / total) * cells;
      return { group, cells: Math.max(1, Math.floor(ideal)), ideal };
    });
  const sum = () => runs.reduce((n, r) => n + r.cells, 0);
  while (sum() > cells) {
    const biggest = runs.reduce((a, b) => (b.cells > a.cells ? b : a));
    if (biggest.cells <= 1) break;
    biggest.cells--;
  }
  while (sum() < cells) {
    const short = runs.reduce((a, b) => (b.ideal - b.cells > a.ideal - a.cells ? b : a));
    short.cells++;
  }
  return runs.map(({ group, cells }) => ({ group, cells }));
}

/** One drawn cell: a label, how many of the bar's cells are filled, and the count. */
export interface TypeCell {
  group: ContextGroup;
  label: string;
  filled: number;
  tokens: string;
}

/** The sum of the six shown groups, which each bar's share is taken of. */
function shownTotal(groups: ContextReport["groups"]): number {
  return GRID.flat().reduce((sum, g) => sum + (groups[g.group] || 0), 0);
}

/** Filled bar cells for a share of the total: rounded, and at least one for any non-zero group. */
export function typeFill(tokens: number, total: number): number {
  if (tokens <= 0 || total <= 0) return 0;
  return Math.min(TYPE_BAR, Math.max(1, Math.round((tokens / total) * TYPE_BAR)));
}

/** A count in the grid's style: `25k`, `4k`, `1.2m`. */
function typeCount(tokens: number): string {
  if (tokens >= 999_500 && tokens < 1e6) return "999k";
  return compactTokens(tokens).toLowerCase();
}

/** The grid's columns of cells; empty when the groups sum to nothing. */
export function typeColumns(report: ContextReport): TypeCell[][] {
  const total = shownTotal(report.groups);
  if (total <= 0) return [];
  return GRID.map((col) =>
    col.map(({ group, label }) => {
      const tokens = report.groups[group] || 0;
      return { group, label, filled: typeFill(tokens, total), tokens: typeCount(tokens) };
    }),
  );
}

/** The grid's width in cells with `columns` of its two columns: a gutter, then the cells. */
export function typesWidth(columns: number): number {
  if (columns <= 0) return 0;
  return GUTTER + columns * TYPE_CELL + (columns - 1) * TYPE_GAP;
}

/** `CONTEXT BY TYPE` and a 2x3 grid of labelled bars; `columns` is how many of the two fit. */
export function ContextTypes(props: { report: ContextReport; columns: 1 | 2 }) {
  const t = useTheme();
  const cols = () => typeColumns(props.report).slice(0, props.columns);
  return (
    <box flexDirection="column" flexShrink={0} width={typesWidth(props.columns)}>
      <text wrapMode="none">
        <Span>{" ".repeat(GUTTER)}</Span>
        <Bold fg={t.muted}>CONTEXT BY TYPE</Bold>
      </text>
      <For each={[0, 1, 2]}>
        {(i) => (
          <text wrapMode="none">
            <Span>{" ".repeat(GUTTER)}</Span>
            <For each={cols()}>
              {(col, c) => {
                const cell = () => col[i];
                return (
                  <>
                    <Span fg={t.muted}>{(cell()?.label ?? "").padEnd(LABEL)}</Span>
                    <Span> </Span>
                    <Span fg={t[TYPE_TONE[cell()?.group ?? "buffer"]]}>
                      {"█".repeat(cell()?.filled ?? 0)}
                    </Span>
                    <Span fg={t.border}>{"░".repeat(TYPE_BAR - (cell()?.filled ?? 0))}</Span>
                    <Span> </Span>
                    <Span fg={t.muted}>{(cell()?.tokens ?? "").padEnd(COUNT)}</Span>
                    <Span>{c() < cols().length - 1 ? " ".repeat(TYPE_GAP) : ""}</Span>
                  </>
                );
              }}
            </For>
          </text>
        )}
      </For>
    </box>
  );
}
