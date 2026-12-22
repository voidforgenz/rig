/** What every transcript row is given. Each kind's row is in `rows/`; `rows/index.ts` lists them. */
import type { SyntaxStyle } from "@opentui/core";
import type { ImageRef } from "../../state/events.ts";
import type { TranscriptItem, TranscriptState } from "../../state/transcript.ts";
import { durationLabel } from "../../text/format.ts";
import type { Unread } from "../model/unread.ts";
import type { Activity } from "./liveness.ts";

/** What the buttons under an unread message do; `ui/model/unread.ts`. */
export type UnreadButtons = Pick<Unread, "edit" | "cancel" | "sendNow">;

export interface TranscriptViewProps {
  transcript: TranscriptState;
  syntax: SyntaxStyle;
  /** The last agent message is still streaming. */
  streaming: boolean;
  expanded: boolean;
  /** The frame counter: spinners, pulses, and the frame arrivals count from. */
  tick: number;
  /** Theme motion: the waiting row's `◉` pulses. */
  motion?: boolean;
  /** Key to the frame it first appeared at: new rows flash and their prose types in. */
  arrivals?: ReadonlyMap<string, number>;
  /** The clock for running spans (the row's own `times` come with the transcript). */
  now: number;
  /** Keys of the tool groups the developer unfolded (see `groupTools`). */
  openRows: ReadonlySet<string>;
  /** A click on a folded group's row. */
  onToggleRow?(key: string): void;
  /** A click on a sent image's chip. */
  onOpenImage?(images: ImageRef[], index: number): void;
  /** A click on a link in Claude's text. */
  onOpenUrl?(url: string): void;
  /** The agent message whose trailing "Your move" block is shown in the tray, or still streaming. */
  liftedKey?: string | undefined;
  /** What the turn is doing; shown on the streaming message's band. Left out in the peek. */
  /** Buttons under your unread messages; none on a subagent's chat. */
  unread?: UnreadButtons | undefined;
  activity?: (Activity & { frame: number; motion: boolean }) | undefined;
}

export type Kind = TranscriptItem["kind"];

/** The item variant whose `kind` covers K (user/agent/thought share one variant). */
export type ItemOf<K extends Kind> = TranscriptItem extends infer T
  ? T extends { kind: infer TK }
    ? K extends TK
      ? T
      : never
    : never
  : never;

export type RowProps<K extends Kind> = TranscriptViewProps & {
  item: ItemOf<K>;
  /** The transcript's last row. */
  last: boolean;
};

/** How long a row has run, to now: absent under a second or when nothing was stamped. */
export function runningFor(props: TranscriptViewProps, key: string): string | undefined {
  const started = props.transcript.times[key]?.startedAt;
  return started === undefined ? undefined : durationLabel(props.now - started);
}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
