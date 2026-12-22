/** The project score in the sidebar feet: tools run and lines changed, kept across sessions. */
import { type Accessor, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import {
  lastSessionTools,
  readScores,
  totalExcept,
  writeSessionScore,
} from "../../persist/score.ts";
import { type Score, sessionScore } from "../../state/score.ts";
import { type Counter, createCounter, footSince } from "../input/feet.tsx";
import { savedTools } from "../input/ticker.tsx";
import { fileChanges } from "../transcript/session-log.ts";
import type { ActiveSession } from "./active-session.ts";

const NO_SCORE: Score = { tools: 0, added: 0, removed: 0 };
const sameScore = (a: Score, b: Score) =>
  a.tools === b.tools && a.added === b.added && a.removed === b.removed;
const addScores = (a: Score, b: Score): Score => ({
  tools: a.tools + b.tools,
  added: a.added + b.added,
  removed: a.removed + b.removed,
});

export interface ProjectScore {
  /** Lines changed per file on the active tab. */
  changes: Accessor<ReturnType<typeof fileChanges>>;
  /** The tools the last other session saved, read when this one becomes ready (not kept live). */
  lastTools: Accessor<ReturnType<typeof lastSessionTools>>;
  tools: Counter;
  added: Counter;
  removed: Counter;
  failedTools(): number;
  /** What the session clock counts from; none until there is something to time. */
  since(): number | undefined;
}

export function createProjectScore(opts: {
  active: ActiveSession;
  /** The project score file; a failed write goes to `onError`. Not kept when absent. */
  file: { path: string; onError?(message: string): void } | undefined;
  now(): number;
  tick: Accessor<number>;
  motion(): boolean;
}): ProjectScore {
  const { active, file } = opts;
  const { view } = active;
  const changes = createMemo(() => fileChanges(view().transcript()));
  const sessionId = () => view().info().sessionId;
  const score = createMemo(() => sessionScore(view().transcript(), changes()), NO_SCORE, {
    equals: sameScore,
  });
  /** Bumped after each score write, so the other sessions' totals are read again. */
  const [writes, setWrites] = createSignal(0);
  /** Every other session's score in this project, read when the session becomes ready. */
  const others = createMemo(
    () => {
      const id = sessionId();
      writes();
      return id !== "" && file ? totalExcept(readScores(file.path), id) : NO_SCORE;
    },
    NO_SCORE,
    { equals: sameScore },
  );
  const lastTools = createMemo(() => {
    const id = sessionId();
    return id !== "" && file ? lastSessionTools(readScores(file.path), id) : [];
  });
  /**
   * Per session: what its stored entry had beyond the live count when it first showed (a resume
   * whose replay rebuilds fewer tools or diff lines), field by field. It is shown and written on
   * top of the live count, so a resume never drops the score and new work adds to it.
   */
  const baselines = new Map<string, Score>();
  const baselineOf = (id: string, live: Score): Score => {
    let base = baselines.get(id);
    if (base === undefined) {
      const stored = file ? readScores(file.path)[id] : undefined;
      base = stored
        ? {
            tools: Math.max(0, stored.tools - live.tools),
            added: Math.max(0, stored.added - live.added),
            removed: Math.max(0, stored.removed - live.removed),
          }
        : NO_SCORE;
      baselines.set(id, base);
    }
    return base;
  };
  /** This session's part of the totals: its baseline plus the live count. */
  const mine = createMemo(
    () => {
      const id = sessionId();
      const live = score();
      return id === ""
        ? live
        : addScores(
            untrack(() => baselineOf(id, live)),
            live,
          );
    },
    NO_SCORE,
    { equals: sameScore },
  );
  /** Per session: the score last written, so one already covered isn't written again. */
  const writtenScores = new Map<string, Score>();
  /** Per session: the saved tools last written (as JSON), so a changed list is written again. */
  const writtenSaved = new Map<string, string>();
  // Any tab's turn end, active or in the background, writes that session's score. The view's
  // `current()` is folded past the turn end even when its signals haven't been pushed.
  onCleanup(
    active.tabs.onTurnEnd((_tabId, tabView) => {
      const path = file?.path;
      const { info, transcript } = tabView.current();
      const id = info.sessionId;
      if (path === undefined || id === "") return;
      const live = sessionScore(transcript, fileChanges(transcript));
      const next = addScores(baselineOf(id, live), live);
      const last = writtenScores.get(id) ?? readScores(path)[id] ?? NO_SCORE;
      const saved = savedTools(transcript);
      const savedKey = JSON.stringify(saved);
      const lastSaved = writtenSaved.get(id) ?? JSON.stringify(readScores(path)[id]?.last ?? []);
      if (
        next.tools <= last.tools &&
        next.added <= last.added &&
        next.removed <= last.removed &&
        savedKey === lastSaved
      )
        return;
      // A failed write is logged and the turn carries on; the next turn's end tries again.
      try {
        writeSessionScore(path, id, next, saved);
        writtenSaved.set(id, savedKey);
        writtenScores.set(id, {
          tools: Math.max(last.tools, next.tools),
          added: Math.max(last.added, next.added),
          removed: Math.max(last.removed, next.removed),
        });
        setWrites((n) => n + 1);
      } catch (error) {
        file?.onError?.(`score: ${error instanceof Error ? error.message : error}`);
      }
    }),
  );
  /** Per session: when it became ready, the clock's start for a resumed session. */
  const readyAts = new Map<string, number>();
  const readyAt = createMemo(() => {
    const id = sessionId();
    if (id === "") return undefined;
    if (!readyAts.has(id)) readyAts.set(id, opts.now());
    return readyAts.get(id);
  });
  // A tab's first value, and a return to it, show at once; only later changes count up.
  const key = () => `${active.tabId()}:${sessionId()}`;
  const counter = (field: keyof Score) =>
    createCounter(() => others()[field] + mine()[field], opts.tick, opts.motion, key);
  return {
    changes,
    lastTools,
    tools: counter("tools"),
    added: counter("added"),
    removed: counter("removed"),
    failedTools: () =>
      view()
        .transcript()
        .items.filter((item) => item.kind === "tool" && item.status === "failed").length,
    since: () => footSince(view().transcript(), readyAt()),
  };
}
