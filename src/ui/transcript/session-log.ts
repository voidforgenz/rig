import { diffLines } from "diff";
import type { ToolContent } from "../../state/events.ts";
import type { TranscriptItem, TranscriptState } from "../../state/transcript.ts";
import { sanitize, toPlainText } from "../../text/sanitize.ts";
import { isSentPrompt } from "./turns.ts";

type FileChange = { path: string; added: number; removed: number };

/** Sanitised only: the panel's turn row masks the line when it draws it. */
const plain = (text: string) => toPlainText(sanitize(text));

/** Each sent prompt's first line as plain text, worked out once per item like `toolDiffs`. */
const promptLines = new WeakMap<TranscriptItem, string>();

/** A prompt's first non-empty line, sanitised; `(image)` when it has no text. */
function promptLine(item: Extract<TranscriptItem, { text: string }>): string {
  const cached = promptLines.get(item);
  if (cached !== undefined) return cached;
  const line =
    plain(item.text)
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l !== "") ?? "(image)";
  promptLines.set(item, line);
  return line;
}

/** Each tool item's per-diff counts. The reducer keeps an unchanged item's identity, so a streamed chunk re-diffs nothing. */
const toolDiffs = new WeakMap<TranscriptItem, FileChange[]>();

/** Lines added and removed by each diff in a tool item, counted once per item. */
function toolChanges(item: Extract<TranscriptItem, { kind: "tool" }>): FileChange[] {
  const cached = toolDiffs.get(item);
  if (cached) return cached;
  const rows = item.content.flatMap((c) =>
    c.type === "diff" ? [{ path: c.path, ...diffCounts([c]) }] : [],
  );
  toolDiffs.set(item, rows);
  return rows;
}

/** Lines added and removed across the diffs in a tool's content. */
export function diffCounts(content: readonly ToolContent[]): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const c of content) {
    if (c.type !== "diff") continue;
    for (const part of diffLines(c.oldText ?? "", c.newText)) {
      if (part.added) added += part.count;
      if (part.removed) removed += part.count;
    }
  }
  return { added, removed };
}

/** Lines changed per file by the session's tools that did not fail: most lines first, ties by path. */
export function fileChanges(tr: TranscriptState): FileChange[] {
  const byPath = new Map<string, FileChange>();
  for (const item of tr.items) {
    if (item.kind !== "tool" || item.status === "failed") continue;
    for (const { path, added, removed } of toolChanges(item)) {
      const row = byPath.get(path) ?? { path, added: 0, removed: 0 };
      row.added += added;
      row.removed += removed;
      byPath.set(path, row);
    }
  }
  return [...byPath.values()].sort(
    (a, b) => b.added + b.removed - (a.added + a.removed) || a.path.localeCompare(b.path),
  );
}

/**
 * The prompts sent so far, numbered from 1 as `turnNumber` counts them; the last is the current
 * turn. Each shows its first non-empty line as plain text, `(image)` when it has none; `key` is
 * the prompt's transcript row.
 */
export function earlierTurns(
  tr: TranscriptState,
): Array<{ key: string; n: number; text: string; current: boolean }> {
  const sent = tr.items.filter(isSentPrompt);
  return sent.map((item, i) => ({
    key: item.key,
    n: i + 1,
    text: promptLine(item),
    current: i === sent.length - 1,
  }));
}
