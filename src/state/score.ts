import type { TranscriptState } from "./transcript.ts";

/** What one session has done: tool calls made and lines changed. */
export interface Score {
  tools: number;
  added: number;
  removed: number;
}

/** Tool calls (failed included) in the transcript, and the line totals over the changed files. */
export function sessionScore(
  tr: TranscriptState,
  changes: readonly { added: number; removed: number }[],
): Score {
  return {
    tools: tr.items.filter((item) => item.kind === "tool").length,
    added: changes.reduce((sum, c) => sum + c.added, 0),
    removed: changes.reduce((sum, c) => sum + c.removed, 0),
  };
}
