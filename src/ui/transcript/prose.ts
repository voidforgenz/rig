/** Which messages show as bubbles, and the text in them. */
import { splitReaction } from "../../state/reactions.ts";
import type { TranscriptItem, TranscriptState } from "../../state/transcript.ts";
import { splitYourMove } from "../../state/your-move.ts";
import { bubbleTime } from "../../text/format.ts";
import type { ItemOf } from "./row.ts";

/** An agent message's prose as shown: no reaction line, nor the `Your move` block the tray took. */
export function proseOf(item: ItemOf<"agent">, liftedKey: string | undefined): string {
  const { body } = splitReaction(item.text);
  return item.key === liftedKey ? (splitYourMove(body, false)?.body ?? body) : body;
}

/** Your messages, and Claude's prose unless the tray took all of it. */
export function isBubble(item: TranscriptItem, liftedKey: string | undefined): boolean {
  if (item.kind === "user") return true;
  return item.kind === "agent" && proseOf(item as ItemOf<"agent">, liftedKey).trim() !== "";
}

/** The widest line of `text`, in terminal cells; a tab counts as a full tab stop. */
export function longestLine(text: string): number {
  return Math.max(
    0,
    ...text
      .split("\n")
      .map((line) => Bun.stringWidth(line.replaceAll("\t", " ".repeat(TAB_CELLS)))),
  );
}

const TAB_CELLS = 4;

/** A bubble's time, dated when no earlier bubble shares its day: when it was read, once it is. */
export function timeOf(
  tr: TranscriptState,
  key: string,
  liftedKey: string | undefined,
): string | undefined {
  const started = tr.times[key]?.readAt ?? tr.times[key]?.startedAt;
  if (started === undefined) return undefined;
  const at = tr.index[key] ?? 0;
  const earlier = tr.items
    .slice(0, at)
    .findLast((it) => isBubble(it, liftedKey) && tr.times[it.key]?.startedAt !== undefined);
  return bubbleTime(started, earlier && tr.times[earlier.key]?.startedAt);
}
