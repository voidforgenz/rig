/**
 * The sidebar feet: a score box over a one-colour `╱` stripe (the turn light) at the bottom of the ticker column and of the
 * panel, level with the input block (its 5 rows, then the surround's bottom row).
 */
import { createMemo, type JSX, untrack } from "solid-js";
import type { TranscriptState } from "../../state/transcript.ts";
import { bubbleTime } from "../../text/format.ts";
import { COUNT_FRAMES, countUp, FLASH_FRAMES } from "../theme/motion.ts";
import { GUTTER } from "../theme/spacing.ts";
import { Bold, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { sessionStart } from "../transcript/turns.ts";
import { INPUT_ROWS, INPUT_SURROUND } from "./input-block.tsx";

/**
 * Rows a foot takes: a box as tall as the input block with a one-line prompt, then the stripe on
 * the surround's bottom row, so the box sits level with the block.
 */
export const FOOT_ROWS = INPUT_ROWS + INPUT_SURROUND.bottom;

const SCORE_CAP = 999_999;

/** A score as six digits, zero-padded, capped at 999999. */
export function scoreDigits(n: number): string {
  return String(Math.min(Math.max(Math.round(n), 0), SCORE_CAP)).padStart(6, "0");
}

const two = (n: number) => String(n).padStart(2, "0");

/** `MM:SS` under an hour, `H:MM:SS` after. */
export function sessionClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const mmss = `${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}`;
  return h > 0 ? `${h}:${mmss}` : mmss;
}

/**
 * When the session's clock starts: its first prompt, else (a resumed session, whose replayed items
 * have no times) when it became ready, else undefined (nothing yet, so `00:00`).
 */
export function footSince(tr: TranscriptState, readyAt: number | undefined): number | undefined {
  return sessionStart(tr) ?? (tr.items.length > 0 ? readyAt : undefined);
}

export interface Counter {
  /** The number to draw now. */
  shown(): number;
  /** The box is `warnBand`: the value rose under FLASH_FRAMES frames ago. */
  flashing(): boolean;
  /** A count-up or flash still needs frames. */
  running(): boolean;
}

/**
 * A score that counts up to each new value over COUNT_FRAMES and flashes when it rises, with
 * motion on. The first value under a `key` (a session, a tab) shows at once, as does every value
 * with motion off.
 */
export function createCounter(
  value: () => number,
  tick: () => number,
  motion: () => boolean,
  key: () => string = () => "",
): Counter {
  type Run = { key: string; from: number; to: number; at: number; rose: boolean };
  const run = createMemo<Run | undefined>((prev) => {
    const to = value();
    const k = key();
    const frame = untrack(tick);
    if (!prev || prev.key !== k || !untrack(motion)) {
      return { key: k, from: to, to, at: frame - COUNT_FRAMES, rose: false };
    }
    if (to === prev.to) return prev;
    const from = countUp(prev.from, prev.to, frame - prev.at);
    return { key: k, from, to, at: frame, rose: to > prev.to };
  });
  const age = () => tick() - (run()?.at ?? 0);
  return {
    shown: () => {
      const r = run();
      return r ? countUp(r.from, r.to, age()) : value();
    },
    flashing: () => (run()?.rose ?? false) && age() < FLASH_FRAMES,
    running: () => {
      const r = run();
      return r !== undefined && r.from !== r.to && age() < Math.max(COUNT_FRAMES, FLASH_FRAMES);
    },
  };
}

/** One foot: a `raised` box (blank, labels, value, detail, blank) over the turn-light stripe. */
export function Foot(props: {
  width: number;
  left: { label: string; fg: string; hint?: string };
  right: { label: string; hint?: string };
  value: JSX.Element;
  detail: JSX.Element;
  flashing: boolean;
  /** The stripe's colour: whose turn it is. */
  light: string;
}) {
  const t = useTheme();
  // The hints go in the box's width: the right one first, then the left.
  const hints = () => {
    const room = props.width - 2 * GUTTER - 1;
    const left = props.left.hint ?? "";
    const right = props.right.hint ?? "";
    const base = Bun.stringWidth(props.left.label) + Bun.stringWidth(props.right.label);
    const fits = (l: string, r: string) => base + Bun.stringWidth(l) + Bun.stringWidth(r) <= room;
    if (fits(left, right)) return { left, right };
    if (fits(left, "")) return { left, right: "" };
    return { left: "", right: "" };
  };
  return (
    <box flexDirection="column" flexShrink={0} height={FOOT_ROWS}>
      <box
        flexDirection="column"
        paddingX={GUTTER}
        paddingY={1}
        backgroundColor={props.flashing ? t.warnBand : t.raised}
      >
        <box flexDirection="row" justifyContent="space-between">
          <text wrapMode="none">
            <Bold fg={props.left.fg}>{props.left.label}</Bold>
            <Span fg={t.subtle}>{hints().left}</Span>
          </text>
          <text wrapMode="none" fg={t.muted}>
            {props.right.label}
            <Span fg={t.subtle}>{hints().right}</Span>
          </text>
        </box>
        {props.value}
        {props.detail}
      </box>
      <text wrapMode="none" fg={props.light}>
        {"╱".repeat(Math.max(props.width, 0))}
      </text>
    </box>
  );
}

/**
 * The ticker's foot, laid out like the panel's: `1UP` / `TOOLS`, the score (tool calls across the
 * project's sessions) with this session's `N failed` right-aligned under TOOLS, then `tool calls`.
 */
export function TickerFoot(props: {
  tools: number;
  failed: number;
  flashing: boolean;
  width: number;
  light: string;
}) {
  const t = useTheme();
  // The word goes first when the score and the count would touch.
  const failed = () => {
    const word = `${props.failed} failed`;
    const room = props.width - 2 * GUTTER;
    return Bun.stringWidth(scoreDigits(props.tools)) + 1 + Bun.stringWidth(word) <= room
      ? word
      : `${props.failed} ✗`;
  };
  return (
    <Foot
      width={props.width}
      light={props.light}
      left={{ label: "1UP", fg: t.you, hint: " all-time" }}
      right={{ label: "TOOLS", hint: " now" }}
      flashing={props.flashing}
      value={
        <box flexDirection="row" justifyContent="space-between">
          <text wrapMode="none">
            <Bold fg={t.tool}>{scoreDigits(props.tools)}</Bold>
          </text>
          <text wrapMode="none" fg={props.failed > 0 ? t.danger : t.claude}>
            {failed()}
          </text>
        </box>
      }
      detail={
        <text wrapMode="none" fg={t.muted}>
          tool calls
        </text>
      }
    />
  );
}

/** The panel's foot: the session's clock, and lines changed across the project's sessions. */
export function PanelFoot(props: {
  clock: string;
  added: number;
  removed: number;
  since: number | undefined;
  flashing: boolean;
  width: number;
  light: string;
}) {
  const t = useTheme();
  return (
    <Foot
      width={props.width}
      light={props.light}
      left={{ label: "TIME", fg: t.claude }}
      right={{ label: "LINES" }}
      flashing={props.flashing}
      value={
        <box flexDirection="row" justifyContent="space-between">
          <text wrapMode="none">
            <Bold fg={t.you}>{props.clock}</Bold>
          </text>
          <text wrapMode="none">
            <Bold fg={t.claude}>{`+${props.added}`}</Bold>
            <Span> </Span>
            <Bold fg={t.danger}>{`−${props.removed}`}</Bold>
          </text>
        </box>
      }
      detail={
        <text wrapMode="none" truncate fg={t.muted}>
          {props.since === undefined ? " " : `since ${bubbleTime(props.since, undefined)}`}
        </text>
      }
    />
  );
}
