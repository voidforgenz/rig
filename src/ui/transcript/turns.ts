import type { TranscriptItem, TranscriptState } from "../../state/transcript.ts";

/** The first row of the turn holding position `at`: its user row, or the row after a turn_end. */
export function turnStart(tr: TranscriptState, at: number): number {
  const item = tr.items[at];
  const opened = item?.kind === "turn_end" && item.startKey ? tr.index[item.startKey] : undefined;
  if (opened !== undefined) return opened;
  let start = at;
  while (start > 0 && tr.items[start]?.kind !== "user" && tr.items[start - 1]?.kind !== "turn_end")
    start--;
  return start;
}

/** When a finished turn started and ended, and how many distinct files its tools changed (a failed tool changed none). */
export function turnSummary(
  tr: TranscriptState,
  endKey: string,
): { startedAt?: number; endedAt?: number; files: number } {
  const at = tr.index[endKey];
  if (at === undefined) return { files: 0 };
  const start = turnStart(tr, at);
  const paths = new Set<string>();
  for (let i = start; i <= at; i++) {
    const item = tr.items[i];
    if (item?.kind !== "tool" || item.status === "failed") continue;
    for (const c of item.content) if (c.type === "diff") paths.add(c.path);
  }
  const startedAt = tr.items[start] ? tr.times[tr.items[start].key]?.startedAt : undefined;
  const endedAt = tr.times[endKey]?.startedAt;
  return {
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(endedAt === undefined ? {} : { endedAt }),
    files: paths.size,
  };
}

/** A prompt that has been sent: a user row that is not still queued (an image-only prompt counts). */
export function isSentPrompt(
  item: TranscriptItem,
): item is Extract<TranscriptItem, { text: string }> & { kind: "user" } {
  return item.kind === "user" && !item.queued;
}

/** Prompts sent so far. */
export function turnNumber(tr: TranscriptState): number {
  return tr.items.filter(isSentPrompt).length;
}

/** When the first sent prompt started, the clock the HUD's spend is measured against. */
export function sessionStart(tr: TranscriptState): number | undefined {
  const first = tr.items.find(isSentPrompt);
  return first ? tr.times[first.key]?.startedAt : undefined;
}
