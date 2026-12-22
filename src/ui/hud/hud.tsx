import { useTerminalDimensions } from "@opentui/solid";
import { createMemo, For, Show } from "solid-js";
import type { BuildInfo } from "../../platform/build-info.ts";
import { SWITCHES } from "../../privacy/redact.ts";
import type { ContextBreakdown, ContextState } from "../../state/context.ts";
import type { ContextGroup } from "../../state/context-report.ts";
import { paceShare, paceTone, WINDOW_MS } from "../../state/limits.ts";
import type { Stage } from "../../state/stages.ts";
import { currentTask, type PlanEntry, STAGE_LABELS, stageOf } from "../../state/stages.ts";
import type { Limits, LimitWindow } from "../../state/usage.ts";
import { bigDigits, clip, clockSpan, compactTokens, contextBar } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { GUTTER } from "../theme/spacing.ts";
import { Bold, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { ContextTypes, TYPE_TONE, typeColumns, typeSplit, typesWidth } from "./context-types.tsx";
import { type ResetRow, Resets, resetsWidth } from "./resets.tsx";
import { STRIP_MIN, TodoStrip } from "./todo-strip.tsx";

/** Context % that tints the reading; the adapter does not report its auto-compact point. */
export const CONTEXT_WARN_PERCENT = 75;

/** A group's name in the key under the TOKENS bar, short so the key fits under the limit bars. */
const KEY_LABEL: Record<ContextGroup, string> = {
  messages: "msgs",
  system: "sys",
  tools: "tools",
  memory: "mem",
  skills: "skills",
  buffer: "buf",
};

/** Terminal rows under which the HUD folds to one line. */
export const HUD_COMPACT_BELOW = 40;

/** Cells in the context fade bar and in each limit bar. */
const BAR_CELLS = 14;
/** Column widths: the turn (at least `TURN` and a gap); the context digits (at least) and its bar column; a limit. */
const TURN_MIN = 6;
const DIGITS_MIN = 13;
/** Wide enough for `$12.40 in 1h05` under the bar. */
const CONTEXT_TAIL = 17;
const LIMIT_COL = BAR_CELLS + 3;
/** Columns the limit columns leave the todo strip before they start to drop. */
const TODO_WANT = 40;

interface LimitCol {
  label: string;
  /** Undefined draws `no data`: the window is not known yet. */
  window?: LimitWindow;
  /** The compact line's name for it. */
  short: string;
  /** The window's length, which the pace tick measures against. */
  windowMs: number;
  /** The account has no such limit (5H on Max): drawn greyed as `n/a on Max`. */
  na?: boolean;
}

/**
 * The limit columns, left to right: 5H (`na` when `/usage` has none), WEEK, then each model;
 * none on an API key.
 */
export function limitCols(limits: Limits | undefined): LimitCol[] {
  const fiveHour = { label: "5H", short: "5h", windowMs: WINDOW_MS.fiveHour };
  if (limits === undefined) {
    return [fiveHour, { label: "WEEK", short: "wk", windowMs: WINDOW_MS.week }];
  }
  if (!limits.available) return [];
  const cols: LimitCol[] = [
    limits.fiveHour ? { ...fiveHour, window: limits.fiveHour } : { ...fiveHour, na: true },
  ];
  cols.push({ label: "WEEK", window: limits.week, short: "wk", windowMs: WINDOW_MS.week });
  for (const m of limits.models)
    cols.push({ label: m.name.toUpperCase(), window: m, short: m.name, windowMs: WINDOW_MS.week });
  return cols;
}

/**
 * How much of a column's window has gone, 0..1; undefined (no tick) without a reset time, once
 * it is past, or when it is further off than the window is long (a stale `/usage` time rolled on).
 */
function limitPace(c: LimitCol, now: number): number | undefined {
  const at = c.window?.resetsAt;
  if (at === undefined || at <= now || at - now > c.windowMs) return undefined;
  return paceShare(at, c.windowMs, now);
}

/** The RESETS rows for these limit columns, in their order, at most three. */
function resetRows(cols: readonly LimitCol[]): ResetRow[] {
  return cols.slice(0, 3).map((c) => {
    const row: ResetRow = { name: c.label.toLowerCase() };
    if (c.na) row.na = true;
    if (c.window?.resetsAt !== undefined) row.resetsAt = c.window.resetsAt;
    return row;
  });
}

/**
 * What goes first when the HUD is narrow, as `limitCols` indexes, RESETS or a column of the type
 * grid. With a grid to draw: RESETS, a 5H that is `n/a`, then the grid's `types` columns; without
 * one: that 5H, then RESETS. Then the models right-most first, a 5H with data, and WEEK (on Max
 * the only binding limit) last.
 */
function dropOrder(all: readonly LimitCol[], types: number): Array<number | "resets" | "types"> {
  const fiveHour = all[0]?.label === "5H" ? 0 : undefined;
  const week = all.findIndex((c) => c.label === "WEEK");
  const models = all.map((_, i) => i).filter((i) => i !== fiveHour && i !== week);
  const order: Array<number | "resets" | "types"> = [];
  if (types > 0) order.push("resets");
  if (fiveHour !== undefined && all[fiveHour]?.na) order.push(fiveHour);
  if (types === 0) order.push("resets");
  for (let i = 0; i < types; i++) order.push("types");
  order.push(...models.reverse());
  if (fiveHour !== undefined && !all[fiveHour]?.na) order.push(fiveHour);
  if (week !== -1) order.push(week);
  return order;
}

type BarRun = { kind: "fill" | "empty" | "tick"; text: string };

/** A limit bar as runs: `filled` cells, the rest empty, and the tick cell (if any) over either. */
function barRuns(filled: number, tick: number | undefined): BarRun[] {
  const runs: BarRun[] = [];
  for (let i = 0; i < BAR_CELLS; i++) {
    const kind = i === tick ? "tick" : i < filled ? "fill" : "empty";
    const glyph = kind === "tick" ? "│" : kind === "fill" ? "█" : "░";
    const last = runs[runs.length - 1];
    if (last && last.kind === kind && kind !== "tick") last.text += glyph;
    else runs.push({ kind, text: glyph });
  }
  return runs;
}

/** A percent as drawn: rounded and held to 0-100 (the `/usage` parser does not bound it). */
function shownPercent(percent: number): number {
  return Math.max(0, Math.min(100, Math.round(percent)));
}

/** `text` cut to `width` cells with an ellipsis and padded out to it; spacing inside it is kept. */
function cell(text: string, width: number): string {
  if (width <= 0) return "";
  const cut = Bun.stringWidth(text) <= width ? text : `${[...text].slice(0, width - 1).join("")}…`;
  return cut + " ".repeat(Math.max(0, width - Bun.stringWidth(cut)));
}

/** The spend as a short label: `$0.42` for USD, `0.42 EUR` otherwise, `—` when unknown. */
export function spentLabel(cost: ContextState["cost"]): string {
  if (cost === undefined || !Number.isFinite(cost.amount)) return "—";
  const amount = cost.amount.toFixed(2);
  return cost.currency === "USD" ? `$${amount}` : `${amount} ${cost.currency}`;
}

/** The colour token for the context digits: danger once the reading reaches the warn mark. */
export function contextTone(percent: number): "tool" | "danger" {
  return percent >= CONTEXT_WARN_PERCENT ? "danger" : "tool";
}

/**
 * The arcade HUD: TURN and CONTEXT as big digits, one column per plan limit, RESETS, the
 * context by type, and the todo plan at the right. What doesn't fit drops in `dropOrder` before
 * the plan is left under 40 columns. Compact folds it to one line.
 */
export function Hud(props: {
  turn: number;
  percent: number | undefined;
  cost: ContextState["cost"];
  /** Tokens in use and the window size, shown as `76K/200K` when both are known. */
  used?: number;
  size?: number;
  /** A local model: the warning reads `near limit`, as nothing auto-compacts. */
  local?: boolean;
  /** When the session's first prompt started; spend is shown "in" the time since. */
  since: number | undefined;
  now: number;
  /** The account's plan limits; undefined until known. */
  limits?: Limits | undefined;
  /** The tab's last `/context` breakdown (Claude tabs); the type bars draw it. */
  breakdown?: ContextBreakdown | undefined;
  /** Rig's commit and Claude Code's version, once read. */
  build?: BuildInfo | undefined;
  /** Claude's todo plan, shown at the right. */
  tasks: PlanEntry[];
  /** Stages the tab's earlier sessions finished (`TasksState.carried`). */
  carried?: readonly Stage[];
  compact: boolean;
}) {
  const t = useTheme();
  const dims = useTerminalDimensions();
  const { state: redactState, show } = useDisplay();
  /** The redacted-mode chip: shown only while on, `STRICT` when every switch is. */
  const chip = () => {
    const s = redactState();
    if (!s.on || s.switches.length === 0) return undefined;
    return SWITCHES.every((x) => s.switches.includes(x)) ? "REDACTED · STRICT" : "REDACTED";
  };
  const turnText = () => String(props.turn).padStart(2, "0");
  /** Before the first reading the context reads 0%, in the muted colour. */
  const percentText = () => `${Math.round(props.percent ?? 0)}%`;
  const age = () => (props.since === undefined ? undefined : clockSpan(props.now - props.since));
  const spent = () => {
    const label = spentLabel(props.cost);
    return label === "—" ? "" : label;
  };
  const hot = () => (props.percent ?? 0) >= CONTEXT_WARN_PERCENT;
  const cue = () => (hot() ? (props.local ? "near limit" : "compact soon") : "");
  const counts = () =>
    props.used !== undefined && props.size !== undefined
      ? `${compactTokens(props.used)}/${compactTokens(props.size)}`
      : "no data";
  const contextRows = () => bigDigits(String(Math.round(props.percent ?? 0)));
  /** The digits, a space and the small `%` on their bottom row, and one cell of gap. */
  const digitsCol = () => Math.max(DIGITS_MIN, (contextRows()[0]?.length ?? 0) + 3);
  const contextRow = (i: number) => `${contextRows()[i] ?? ""}${i === 2 ? " %" : ""}`;
  const digitsColour = () =>
    props.percent === undefined ? t.muted : t[contextTone(props.percent)];
  const bar = () => contextBar(props.percent ?? 0, BAR_CELLS, CONTEXT_WARN_PERCENT);
  /** The bar as the mix in use, by group, from the last `/context` reading (Claude tabs only). */
  const split = () =>
    props.local || props.breakdown === undefined
      ? []
      : typeSplit(props.breakdown.groups, bar().used);
  const turnRows = () => bigDigits(turnText());
  /** The turn's digits and a three-cell gap, never narrower than `TURN` and its gap. */
  const turnCol = () => Math.max(TURN_MIN, (turnRows()[0]?.length ?? 0) + 3);
  const leftBase = () => GUTTER + turnCol() + digitsCol() + CONTEXT_TAIL;
  /** The type grid's columns wanted: none on a local tab or without a breakdown to draw. */
  const wantTypes = () =>
    props.local || props.breakdown === undefined
      ? 0
      : Math.min(2, typeColumns(props.breakdown).length);
  /**
   * The limit columns, the RESETS rows and the type grid, fitted so the todo strip keeps 40
   * columns. They drop in `dropOrder`; what stays keeps its left-to-right order.
   */
  const fit = createMemo(() => {
    const all = limitCols(props.limits);
    const room = dims().width - TODO_WANT - leftBase();
    let types = wantTypes();
    const kept = new Set(all.keys());
    let resets = all.length > 0;
    const shown = () => all.filter((_, i) => kept.has(i));
    const width = () =>
      shown().length * LIMIT_COL +
      (resets ? resetsWidth(resetRows(shown())) : 0) +
      typesWidth(types);
    for (const drop of dropOrder(all, types)) {
      if (width() <= room) break;
      if (drop === "resets") resets = false;
      else if (drop === "types") types--;
      else kept.delete(drop);
    }
    if (width() > room) return { cols: [], rows: [], types: 0 };
    return { cols: shown(), rows: resets ? resetRows(shown()) : [], types };
  });
  const cols = () => fit().cols;
  /**
   * With a reading but the type grid crowded out, the row under the bar names every group the bar
   * draws, in its order, running on under the limit bars (that row is empty); spend moves up
   * beside the counts. Groups past the room are left off.
   */
  const key = createMemo(() => {
    if (split().length === 0 || fit().types > 0) return [];
    const room = CONTEXT_TAIL + cols().length * LIMIT_COL;
    const out: Array<{ group: ContextGroup; label: string }> = [];
    let width = 0;
    for (const { group } of split()) {
      const add = 1 + KEY_LABEL[group].length + (out.length > 0 ? 1 : 0);
      if (width + add > room) break;
      out.push({ group, label: KEY_LABEL[group] });
      width += add;
    }
    return out;
  });
  const keyWidth = () => key().reduce((n, k, i) => n + 1 + k.label.length + (i > 0 ? 1 : 0), 0);
  const typesCol = () => typesWidth(fit().types);
  const resetsCol = () => (fit().rows.length > 0 ? resetsWidth(fit().rows) : 0);
  const leftWidth = createMemo(() => leftBase() + cols().length * LIMIT_COL);
  const todoWidth = () => dims().width - leftWidth() - resetsCol() - typesCol() - 2 * GUTTER;
  const showTodo = () => todoWidth() >= STRIP_MIN;
  const colTone = (c: LimitCol) =>
    c.window ? t[paceTone(c.window.percent, limitPace(c, props.now))] : t.muted;
  /** The tail's header: `TOKENS`, with the cue beside it when it fits, else in its place. */
  const tailHead = () =>
    cue() === "" ? "TOKENS" : 7 + cue().length <= CONTEXT_TAIL ? `TOKENS ${cue()}` : cue();
  /** The compact line leaves out a limit the account does not have. */
  const compactLimits = () => limitCols(props.limits).filter((c) => !c.na);
  const compactReading = (c: LimitCol) => (c.window ? `${shownPercent(c.window.percent)}%` : "—");
  /** The chip and its separator, first on the compact line so no width can cut it. */
  const lead = " ".repeat(GUTTER);
  const compactChip = () => (chip() === undefined ? lead : `${lead}${chip()} · `);
  const compactHead = () =>
    `${compactChip()}TURN ${turnText()} · CTX ${percentText()}${cue() ? ` · ${cue()}` : ""}${compactLimits()
      .map((c) => ` · ${c.short} ${compactReading(c)}`)
      .join("")}`;
  const todoDone = () => props.tasks.filter((e) => e.status === "completed").length;
  const todoTask = () => stageOf(currentTask(props.tasks)?.content ?? "");
  const todoNow = () => show(todoTask().text);
  /** The current task's stage, named on the compact line. */
  const todoStage = () => {
    const stage = todoTask().stage;
    return stage === undefined ? "" : ` · ${STAGE_LABELS[stage]}`;
  };
  const todoHead = () => ` · todo ${todoDone()}/${props.tasks.length}${todoStage()}`;
  return (
    <Show
      when={!props.compact}
      fallback={
        <text wrapMode="none" height={1}>
          <Span>{lead}</Span>
          <Show when={chip()}>
            <Bold fg={t.you}>{chip()}</Bold>
            <Span fg={t.muted}>{" · "}</Span>
          </Show>
          <Span fg={t.muted}>{"TURN "}</Span>
          <Span fg={t.you}>{turnText()}</Span>
          <Span fg={t.muted}>{" · CTX "}</Span>
          <Span fg={digitsColour()}>{percentText()}</Span>
          <Show when={cue()}>
            <Span fg={t.danger}>{` · ${cue()}`}</Span>
          </Show>
          <For each={compactLimits()}>
            {(c) => (
              <>
                <Span fg={t.muted}>{` · ${c.short} `}</Span>
                <Span fg={colTone(c)}>{compactReading(c)}</Span>
              </>
            )}
          </For>
          <Show when={props.tasks.length > 0}>
            <Span fg={t.muted}>{todoHead()}</Span>
            <Show when={todoNow()}>
              <Span fg={t.muted}>{" · "}</Span>
              <Span fg={t.fg}>
                {clip(
                  todoNow(),
                  Math.max(0, dims().width - compactHead().length - todoHead().length - 3 - GUTTER),
                )}
              </Span>
            </Show>
          </Show>
        </text>
      }
    >
      <box flexDirection="row" height={6} paddingY={1} flexShrink={0} overflow="hidden">
        <Show when={chip()}>
          {/* On the padding row above the digits, so no column or the todo strip gives way to it. */}
          <box position="absolute" top={0} right={GUTTER} zIndex={2}>
            <text wrapMode="none">
              <Bold fg={t.you}>{chip()}</Bold>
            </text>
          </box>
        </Show>
        <box flexDirection="column" flexShrink={0} width={leftWidth()}>
          <text wrapMode="none">
            <Span>{" ".repeat(GUTTER)}</Span>
            <Bold fg={t.muted}>{cell("TURN", turnCol())}</Bold>
            <Bold fg={t.muted}>{cell("CONTEXT", digitsCol())}</Bold>
            <Show when={tailHead() !== "TOKENS"}>
              <Show when={tailHead().startsWith("TOKENS")}>
                <Bold fg={t.muted}>{"TOKENS "}</Bold>
              </Show>
              <Span fg={t.danger}>
                {cell(cue(), CONTEXT_TAIL - (tailHead().startsWith("TOKENS") ? 7 : 0))}
              </Span>
            </Show>
            <Show when={tailHead() === "TOKENS"}>
              <Bold fg={t.muted}>{cell("TOKENS", CONTEXT_TAIL)}</Bold>
            </Show>
            <For each={cols()}>
              {(c) => (
                <Show when={c.na} fallback={<Bold fg={t.muted}>{cell(c.label, LIMIT_COL)}</Bold>}>
                  <Span fg={t.muted}>{cell(c.label, LIMIT_COL)}</Span>
                </Show>
              )}
            </For>
          </text>
          <For each={[0, 1, 2]}>
            {(i) => (
              <text wrapMode="none">
                <Span>{" ".repeat(GUTTER)}</Span>
                <Span fg={t.you}>{cell(turnRows()[i] ?? "", turnCol())}</Span>
                <Span fg={digitsColour()}>{cell(contextRow(i), digitsCol())}</Span>
                <Show
                  when={i === 1}
                  fallback={
                    <Show
                      when={i === 2 && key().length > 0}
                      fallback={
                        <Span fg={t.muted}>
                          {cell(
                            i === 0
                              ? `${counts()}${key().length > 0 && spent() ? ` ${spent()}` : ""}`
                              : `${spent()}${spent() && age() ? ` in ${age()}` : ""}`,
                            CONTEXT_TAIL,
                          )}
                        </Span>
                      }
                    >
                      <For each={key()}>
                        {(k, n) => (
                          <>
                            <Span fg={t[TYPE_TONE[k.group]]}>{"■"}</Span>
                            <Span fg={t.muted}>{k.label}</Span>
                            <Span>{n() < key().length - 1 ? " " : ""}</Span>
                          </>
                        )}
                      </For>
                      <Span>{" ".repeat(Math.max(0, CONTEXT_TAIL - keyWidth()))}</Span>
                    </Show>
                  }
                >
                  <Show
                    when={split().length > 0}
                    fallback={
                      <>
                        <Span fg={t[contextTone(props.percent ?? 0)]}>
                          {"█".repeat(bar().used)}
                        </Span>
                        <Span fg={t.border}>{"░".repeat(BAR_CELLS - bar().used)}</Span>
                      </>
                    }
                  >
                    <For each={split()}>
                      {(run) => <Span fg={t[TYPE_TONE[run.group]]}>{"█".repeat(run.cells)}</Span>}
                    </For>
                    <Span fg={t.border}>{"░".repeat(BAR_CELLS - bar().used)}</Span>
                  </Show>
                  <Span>{" ".repeat(CONTEXT_TAIL - BAR_CELLS)}</Span>
                </Show>
                <For each={cols()}>
                  {(c) => {
                    const pct = () => (c.window ? shownPercent(c.window.percent) : undefined);
                    const tone = () => colTone(c);
                    const tick = () => {
                      const pace = limitPace(c, props.now);
                      return pace === undefined
                        ? undefined
                        : Math.min(BAR_CELLS - 1, Math.floor(pace * BAR_CELLS));
                    };
                    const runs = () =>
                      barRuns(Math.round(((pct() ?? 0) / 100) * BAR_CELLS), tick());
                    return (
                      <>
                        <Show when={i === 0}>
                          <Show
                            when={c.na}
                            fallback={
                              <Bold fg={tone()}>
                                {cell(pct() === undefined ? "no data" : `${pct()}%`, LIMIT_COL)}
                              </Bold>
                            }
                          >
                            <Span fg={t.muted}>{cell("n/a on Max", LIMIT_COL)}</Span>
                          </Show>
                        </Show>
                        <Show when={i === 1}>
                          <For each={runs()}>
                            {(run) =>
                              run.kind === "tick" ? (
                                <Bold fg={t.fg}>{run.text}</Bold>
                              ) : (
                                <Span fg={run.kind === "fill" ? tone() : t.border}>{run.text}</Span>
                              )
                            }
                          </For>
                          <Span>{" ".repeat(LIMIT_COL - BAR_CELLS)}</Span>
                        </Show>
                      </>
                    );
                  }}
                </For>
              </text>
            )}
          </For>
        </box>
        <Show when={fit().rows.length > 0}>
          <Resets rows={fit().rows} now={props.now} width={resetsCol()} />
        </Show>
        <Show when={fit().types > 0 ? props.breakdown : undefined} keyed>
          {(report: ContextBreakdown) => (
            <ContextTypes report={report} columns={fit().types as 1 | 2} />
          )}
        </Show>
        <Show when={showTodo()}>
          <TodoStrip
            tasks={props.tasks}
            width={todoWidth()}
            build={props.build}
            {...(props.carried ? { carried: props.carried } : {})}
          />
        </Show>
      </box>
    </Show>
  );
}
