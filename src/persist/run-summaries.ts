/**
 * What the /resume picker shows for each run: a one-line description, open-loop counts, and the
 * same for every tab and its earlier sessions. Pure: all disk access goes through `read`.
 */

import { openLoops } from "../state/recap.ts";
import { lastPlan, type RigLogRead, restoreObserver } from "./rig-log.ts";
import type { RunRecord, RunTab } from "./runs.ts";

export interface TabSummary {
  tab: RunTab;
  line: string;
  openLoops: number;
  earlier: { sessionId: string; line: string }[];
}

export interface RunSummary {
  run: RunRecord;
  line: string;
  tabs: TabSummary[];
  openLoops: number;
}

const UNTITLED = "Untitled run";
const EMPTY: RigLogRead = { records: [], skipped: 0 };

export function summarizeRuns(
  runs: RunRecord[],
  read: (sessionId: string) => RigLogRead,
  titles: Map<string, string>,
): RunSummary[] {
  const safeRead = (sessionId: string): RigLogRead => {
    try {
      return read(sessionId);
    } catch {
      return EMPTY;
    }
  };
  /** The session's merged observer result, folded once for both its line and its loops. */
  const observed = (sessionId: string, log: RigLogRead) => {
    const r = restoreObserver(sessionId, log);
    return r?.type === "observer_result" ? r : undefined;
  };
  const lineFor = (sessionId: string, recap: string | undefined): string =>
    recap || titles.get(sessionId) || UNTITLED;

  return runs.map((run) => {
    const tabs = run.tabs.map((tab): TabSummary => {
      const log = safeRead(tab.sessionId);
      const observer = observed(tab.sessionId, log);
      return {
        tab,
        line: lineFor(tab.sessionId, observer?.recap),
        openLoops: openLoops(lastPlan(log, tab.sessionId), observer?.openLoops ?? []).length,
        earlier: tab.earlier.map((sessionId) => ({
          sessionId,
          line: lineFor(sessionId, observed(sessionId, safeRead(sessionId))?.recap),
        })),
      };
    });
    const newest = tabs.reduce<TabSummary | undefined>(
      (best, t) => (!best || t.tab.lastActiveAt > best.tab.lastActiveAt ? t : best),
      undefined,
    );
    return {
      run,
      line: newest?.line ?? UNTITLED,
      tabs,
      openLoops: tabs.reduce((sum, t) => sum + t.openLoops, 0),
    };
  });
}
