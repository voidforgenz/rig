import { children, createMemo, For, type JSX, Show } from "solid-js";
import { isShell } from "../../detectors/tools.ts";
import { TICKER_MAX_WIDTH } from "../../persist/layout.ts";
import { SAVED_TOOLS, type SavedTool } from "../../persist/score.ts";
import type { TranscriptState } from "../../state/transcript.ts";
import { clip, spinnerFrame, stripe } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { GUTTER, MARK } from "../theme/spacing.ts";
import { Bold, Span } from "../theme/span.tsx";
import { mix, tone } from "../theme/theme.ts";
import { useTheme } from "../theme/theme-context.ts";
import { isQueryTitle, shownParts, type ToolLabel, toolLabel } from "../transcript/tool-label.ts";
import { FOOT_ROWS } from "./feet.tsx";

/** Columns the ticker's draggable right edge takes, beside the column. */
export const TICKER_EDGE = 1;
/** The terminal width from which the ticker shows beside the thread. */
export const TICKER_MIN_COLUMNS = 140;
/** Rows over which a finished tool fades toward the ground, and the fade per row. */
const FADE_ROWS = 5;
const FADE_STEP = 0.12;
/** Widest the ticker goes, and so wider than any column: the heading's stripe is clipped to the row, never wrapped. */
const RULE = stripe(TICKER_MAX_WIDTH);
/** Frames the empty state's `INSERT PROMPT` stays drawn, then hidden, with motion on. */
const BLINK_FRAMES = 7;

export interface TickerRow {
  key: string;
  name: string;
  detail: string;
  /** What the detail is, so redacted mode knows what to bar. */
  detailKind?: ToolLabel["detailKind"];
  /** The name is a shell command or a query title, masked as a command. */
  command: boolean;
  state: "running" | "done" | "failed";
  /** 0 for the newest tool. */
  age: number;
}

const sameRow = (a: TickerRow, b: TickerRow) =>
  a.key === b.key &&
  a.name === b.name &&
  a.detail === b.detail &&
  a.detailKind === b.detailKind &&
  a.command === b.command &&
  a.state === b.state &&
  a.age === b.age;

/**
 * The newest `limit` tool calls, newest first; `pending` and `in_progress` both read as running.
 * Given the `previous` rows, unchanged rows keep their objects, and when none changed the previous
 * array itself comes back, so a streamed text chunk leaves the ticker's list untouched.
 */
export function tickerRows(
  tr: TranscriptState,
  limit: number,
  previous?: readonly TickerRow[],
): TickerRow[] {
  const rows: TickerRow[] = [];
  for (let i = tr.items.length - 1; i >= 0 && rows.length < limit; i--) {
    const item = tr.items[i];
    if (item?.kind !== "tool") continue;
    const label = toolLabel(item);
    const row: TickerRow = {
      key: item.key,
      name: label.name,
      detail: label.detail ?? "",
      ...(label.detailKind ? { detailKind: label.detailKind } : {}),
      command: isShell(item) || isQueryTitle(item),
      state: item.status === "failed" ? "failed" : item.status === "completed" ? "done" : "running",
      age: rows.length,
    };
    const before = previous?.[row.age];
    rows.push(before && sameRow(before, row) ? before : row);
  }
  return previous && previous.length === rows.length && rows.every((r, i) => r === previous[i])
    ? (previous as TickerRow[])
    : rows;
}

/** The session's newest finished tools, newest first, as score.json keeps them (running ones skipped). */
export function savedTools(tr: TranscriptState): SavedTool[] {
  const saved: SavedTool[] = [];
  for (const row of tickerRows(tr, Number.POSITIVE_INFINITY)) {
    if (row.state === "running") continue;
    saved.push({
      name: row.name,
      ...(row.detail ? { detail: row.detail } : {}),
      ...(row.detailKind ? { detailKind: row.detailKind } : {}),
      command: row.command,
      state: row.state,
    });
    if (saved.length === SAVED_TOOLS) break;
  }
  return saved;
}

/**
 * The tool ticker: a `ticker` title row (like the panel's sections) over the latest tool calls, older
 * ones fading out. `height` is the column's; a `foot` takes its bottom FOOT_ROWS, and a `tray` docks
 * directly above the foot, with spare room between the last tool row and it. The
 * rows give way to the tray first; a tray (your move) also takes the empty state's place. With no
 * tools yet, the empty state is `INSERT PROMPT` and the `saved` tools of the last session.
 */
export function Ticker(props: {
  /** The column's width, its GUTTER cells of padding on each side included. */
  width: number;
  transcript: TranscriptState;
  tick: number;
  height: number;
  motion: boolean;
  tray?: JSX.Element;
  /** Claude's thinking as it arrives, just above the foot while a turn runs. */
  thinking?: JSX.Element;
  /** The last session's finished tools, newest first, listed while the ticker is idle. */
  saved?: readonly SavedTool[];
  foot?: JSX.Element;
}) {
  const t = useTheme();
  const display = useDisplay();
  const foot = children(() => props.foot);
  const tray = children(() => props.tray);
  const thinking = children(() => props.thinking);
  const room = () => props.height - (foot() ? FOOT_ROWS : 0);
  const rows = createMemo<TickerRow[]>((previous) =>
    tickerRows(props.transcript, Math.max(0, room() - 1), previous),
  );
  /** Cells left for a row's text: the width less the GUTTER cells of padding on each side. */
  const rowCells = () => props.width - 2 * GUTTER;
  const fade = (age: number) => Math.min(age, FADE_ROWS) * FADE_STEP;
  /** What is left of the row's width after the glyph and name, for the detail. */
  const detailRoom = (name: string) => rowCells() - 2 - Bun.stringWidth(name) - 2;
  /** No tools and no tray: the empty state shows under the heading. */
  const idle = () => rows().length === 0 && !tray() && !thinking();
  const prompt = () => !props.motion || Math.floor(props.tick / BLINK_FRAMES) % 2 === 0;
  return (
    <box flexDirection="column" flexGrow={1}>
      <box flexDirection="column" flexShrink={1} overflow="hidden">
        <box flexDirection="row" flexShrink={0} height={1}>
          <text wrapMode="none" flexShrink={0} marginLeft={MARK}>
            <Bold fg={t.tool}>ticker</Bold>
          </text>
          <box
            flexGrow={1}
            flexShrink={1}
            flexBasis={0}
            height={1}
            overflow="hidden"
            marginLeft={1}
          >
            <text wrapMode="none" fg={t.border}>
              {RULE}
            </text>
          </box>
        </box>
        <For each={rows()}>
          {(row) => {
            const shown = () =>
              shownParts(
                {
                  name: row.name,
                  ...(row.detail ? { detail: row.detail } : {}),
                  ...(row.detailKind ? { detailKind: row.detailKind } : {}),
                },
                row.command,
                display,
              );
            const name = () => clip(shown().name, rowCells() - 2);
            const detail = () => clip(shown().detail ?? "", detailRoom(name()));
            const dim = (color: string) => tone(t, mix(color, t.bg, 1 - fade(row.age)));
            return (
              <text flexShrink={0}>
                {row.state === "running" ? (
                  <Bold fg={t.you}>{`${spinnerFrame(props.tick)} ${name()}`}</Bold>
                ) : row.state === "failed" ? (
                  <Span fg={t.danger}>{`✗ ${name()}`}</Span>
                ) : (
                  <Span fg={dim(t.tool)}>{`✓ ${name()}`}</Span>
                )}
                {detail() && detailRoom(name()) > 1 ? (
                  <Span fg={row.state === "done" ? dim(t.muted) : t.muted}>{`  ${detail()}`}</Span>
                ) : null}
              </text>
            );
          }}
        </For>
      </box>
      <Show when={idle()}>
        <box flexDirection="column" flexGrow={1} overflow="hidden">
          <text flexShrink={0}> </text>
          <text wrapMode="none" flexShrink={0} marginLeft={MARK}>
            {prompt() ? <Bold fg={t.tool}>INSERT PROMPT</Bold> : " "}
          </text>
          <text flexShrink={0}> </text>
          <Show
            when={(props.saved?.length ?? 0) > 0}
            fallback={
              <text wrapMode="none" flexShrink={0} marginLeft={MARK} fg={t.subtle}>
                tools show up here
              </text>
            }
          >
            <text wrapMode="none" flexShrink={0} marginLeft={MARK} fg={t.subtle}>
              last session
            </text>
            <For each={props.saved}>
              {(row) => {
                const shown = () =>
                  shownParts(
                    {
                      name: row.name,
                      ...(row.detail ? { detail: row.detail } : {}),
                      ...(row.detailKind ? { detailKind: row.detailKind } : {}),
                    },
                    row.command,
                    display,
                  );
                const name = () => clip(shown().name, rowCells() - 2);
                const detail = () => clip(shown().detail ?? "", detailRoom(name()));
                return (
                  <text wrapMode="none" flexShrink={0}>
                    <Span fg={t.muted}>{`${row.state === "failed" ? "✗" : "✓"} ${name()}`}</Span>
                    {detail() && detailRoom(name()) > 1 ? (
                      <Span fg={t.subtle}>{`  ${detail()}`}</Span>
                    ) : null}
                  </text>
                );
              }}
            </For>
          </Show>
        </box>
      </Show>
      <Show when={!idle()}>
        <box flexGrow={1} />
      </Show>
      <Show when={tray()}>
        <box
          flexDirection="column"
          flexShrink={0}
          maxHeight={Math.max(0, room())}
          overflow="hidden"
        >
          {tray()}
        </box>
      </Show>
      {thinking()}
      {foot()}
    </box>
  );
}
