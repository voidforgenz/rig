import { createMemo } from "solid-js";
import type { TranscriptState } from "../../../state/transcript.ts";
import { clockLabel, durationLabel } from "../../../text/format.ts";
import { Span } from "../../theme/span.tsx";
import type { Theme } from "../../theme/theme.ts";
import { useTheme } from "../../theme/theme-context.ts";
import { LineRow } from "../line-row.tsx";
import { isBubble } from "../prose.ts";
import { plural, type RowProps } from "../row.ts";
import { turnStart, turnSummary } from "../turns.ts";

/** What the done line says for each way a turn can end, and in which colour. */
function endWord(t: Theme, reason: string): { text: string; fg: string } {
  switch (reason) {
    case "end_turn":
      return { text: "done", fg: t.ok };
    case "cancelled":
      return { text: "stopped", fg: t.muted };
    case "max_tokens":
    case "max_turn_requests":
      return { text: "cut off", fg: t.warn };
    case "refusal":
      return { text: "refused", fg: t.danger };
    default:
      return { text: reason, fg: t.muted };
  }
}

/** Whether the turn ending at `endKey` has a Claude bubble in the thread; its band already carries the time. */
function turnHasBubble(
  tr: TranscriptState,
  endKey: string,
  liftedKey: string | undefined,
): boolean {
  const at = tr.index[endKey];
  if (at === undefined) return false;
  for (let i = turnStart(tr, at); i < at; i++) {
    const it = tr.items[i];
    if (it?.kind === "agent" && isBubble(it, liftedKey)) return true;
  }
  return false;
}

/**
 * Closes a turn on one line: `✓ done · 08:55 · 1m 12s · 2 files changed`, missing parts left out.
 * The clock is left out when the turn has a Claude bubble, whose band shows it.
 */
export function TurnEndRow(props: RowProps<"turn_end">) {
  const t = useTheme();
  const summary = createMemo(() => turnSummary(props.transcript, props.item.key));
  const showClock = () => !turnHasBubble(props.transcript, props.item.key, props.liftedKey);
  const word = () => endWord(t, props.item.stopReason);
  const rest = () => {
    const { startedAt, endedAt, files } = summary();
    const length =
      startedAt === undefined || endedAt === undefined
        ? undefined
        : durationLabel(endedAt - startedAt);
    return [
      endedAt === undefined || !showClock() ? undefined : clockLabel(endedAt),
      length || undefined,
      files > 0 ? `${plural(files, "file")} changed` : undefined,
    ]
      .filter((part) => part !== undefined)
      .map((part) => ` · ${part}`)
      .join("");
  };
  return (
    <LineRow glyph={{ char: props.item.stopReason === "end_turn" ? "✓" : "■", fg: word().fg }}>
      <text wrapMode="none" truncate>
        <Span fg={word().fg}>{word().text}</Span>
        <Span fg={t.subtle}>{rest()}</Span>
      </text>
    </LineRow>
  );
}
