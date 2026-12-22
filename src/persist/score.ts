/**
 * A project's score: one entry per session, at `<root>/.rig/score.json`.
 * Reads never throw; a bad entry is dropped and the rest kept.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { Score } from "../state/score.ts";
import { projectDir } from "./project-dir.ts";

/** Most tool rows an entry keeps for the next session's idle ticker. */
export const SAVED_TOOLS = 6;

const savedTool = z.object({
  name: z.string(),
  detail: z.string().optional(),
  detailKind: z.enum(["path", "query", "other"]).optional(),
  command: z.boolean(),
  state: z.enum(["done", "failed"]),
});

/** A finished tool row kept in score.json, the same data a ticker row draws. */
export type SavedTool = z.infer<typeof savedTool>;

const numbers = z.object({ tools: z.number(), added: z.number(), removed: z.number() });

/** Saved rows read leniently: a malformed row is dropped and the list cut to SAVED_TOOLS. */
function readSaved(value: unknown): SavedTool[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const rows: SavedTool[] = [];
  for (const row of value) {
    const parsed = savedTool.safeParse(row);
    if (parsed.success) rows.push(parsed.data);
  }
  return rows.slice(0, SAVED_TOOLS);
}

export type StoredScore = Score & { at?: number | undefined; last?: SavedTool[] | undefined };

export function scorePath(root: string): string {
  return join(projectDir(root), "score.json");
}

/** Never throws: an unreadable file is `{}`, and an entry that doesn't parse is dropped. */
export function readScores(path: string): Record<string, StoredScore> {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
    const scores: Record<string, StoredScore> = {};
    for (const [id, value] of Object.entries(raw)) {
      const parsed = numbers.safeParse(value);
      if (!parsed.success) continue;
      // `at` and `last` are extras: bad ones are dropped, never the numbers.
      const extra = (value ?? {}) as { at?: unknown; last?: unknown };
      const last = readSaved(extra.last);
      scores[id] = {
        ...parsed.data,
        ...(typeof extra.at === "number" && last ? { at: extra.at, last } : {}),
      };
    }
    return scores;
  } catch {
    return {};
  }
}

/**
 * Raises this session's entry to `score`, field by field: an entry never goes down, so a resume
 * whose replay rebuilds less keeps what was stored. It re-reads first so other Rig windows'
 * entries survive, and renames a temp file over the score so no reader sees half a file. Given
 * `last`, it replaces the entry's saved tools (never merges them) and stamps `at`.
 */
export function writeSessionScore(
  path: string,
  sessionId: string,
  score: Score,
  last?: readonly SavedTool[],
  at: number = Date.now(),
): void {
  const stored = readScores(path);
  const before = stored[sessionId];
  const numbers: Score = before
    ? {
        tools: Math.max(before.tools, score.tools),
        added: Math.max(before.added, score.added),
        removed: Math.max(before.removed, score.removed),
      }
    : score;
  const kept = before?.last && before.at !== undefined ? { at: before.at, last: before.last } : {};
  const next: StoredScore = last ? { ...numbers, at, last: [...last] } : { ...numbers, ...kept };
  const scores = { ...stored, [sessionId]: next };
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(scores, null, 2)}\n`);
  renameSync(temp, path);
}

/** The sum of every session's score but one. */
export function totalExcept(scores: Record<string, Score>, sessionId: string): Score {
  const total: Score = { tools: 0, added: 0, removed: 0 };
  for (const [id, s] of Object.entries(scores)) {
    if (id === sessionId) continue;
    total.tools += s.tools;
    total.added += s.added;
    total.removed += s.removed;
  }
  return total;
}

/** The saved tools of the newest session other than this one (by `at`) that saved any, or none. */
export function lastSessionTools(
  scores: Record<string, StoredScore>,
  sessionId: string,
): SavedTool[] {
  let newest: StoredScore | undefined;
  for (const [id, s] of Object.entries(scores)) {
    if (id === sessionId || s.at === undefined || !s.last?.length) continue;
    if (!newest || s.at > (newest.at ?? 0)) newest = s;
  }
  return newest?.last ?? [];
}
