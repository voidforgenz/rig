import type { TranscriptItem, TranscriptState } from "../../state/transcript.ts";

export type PermissionItem = Extract<TranscriptItem, { kind: "permission" }>;

export function permissionOf(tr: TranscriptState, toolCallId: string): PermissionItem | undefined {
  const at = tr.index[`permission:${toolCallId}`];
  const item = at === undefined ? undefined : tr.items[at];
  return item?.kind === "permission" ? item : undefined;
}

/**
 * One row per tool call: a question or plan approval stands in for its tool row, and a
 * permission shows on the tool's own row when there is one.
 */
export function mergedAway(item: TranscriptItem, tr: TranscriptState): boolean {
  if (item.kind === "tool") {
    return (
      tr.index[`question:${item.toolCallId}`] !== undefined ||
      permissionOf(tr, item.toolCallId)?.isPlanApproval === true
    );
  }
  if (item.kind === "permission") {
    return !item.isPlanApproval && tr.index[`tool:${item.toolCallId}`] !== undefined;
  }
  return false;
}
