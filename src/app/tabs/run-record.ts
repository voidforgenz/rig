/** What `/resume` needs to bring each tab back, kept up to date as the run goes on. */
import type { ContextReading, RunRecord, RunTab } from "../../persist/runs.ts";
import type { Stage } from "../../state/stages.ts";
import type { TabsModel } from "../../ui/tabs-model.ts";
import type { Sessions, TabManagerOptions } from "./types.ts";

/** The run's most recently active tab. */
export const latestTab = (run: RunRecord): RunTab | undefined =>
  run.tabs.reduce<RunTab | undefined>(
    (best, t) => (best === undefined || t.lastActiveAt > best.lastActiveAt ? t : best),
    undefined,
  );

/** What the record keeps about a tab beyond its session. */
export interface TabMeta {
  /** The sessions it held before its current one, newest first. */
  earlier: string[];
  lastActiveAt: number;
  /** Stages a handoff carried onto the current session's strip; empty after /clear. */
  carried: Stage[];
  /** The current session's first prompt is a handoff text. */
  handedOff?: boolean;
  /** The current session's last context reading; none after /clear or handoff. */
  context?: ContextReading;
}

export interface RunRecorderModel {
  meta: Map<string, TabMeta>;
  /** Writes the record. */
  sync(): void;
  /** The active tab is in use now. */
  touchActive(): void;
}

export function createRunRecordSync(opts: {
  runs: TabManagerOptions["runs"];
  onSessions: TabManagerOptions["onSessions"];
  sessions: Sessions;
  tabs: Pick<TabsModel, "tabs">;
  now(): number;
}): RunRecorderModel {
  const { sessions } = opts;
  const meta = new Map<string, TabMeta>();

  const sync = () => {
    opts.onSessions?.(
      [...sessions].flatMap(([tabId, { controller, localModel }]) =>
        controller.sessionId === undefined
          ? []
          : [
              {
                sessionId: controller.sessionId,
                local: localModel !== undefined,
                ...(meta.get(tabId)?.handedOff ? { handedOff: true } : {}),
              },
            ],
      ),
    );
    if (!opts.runs) return;
    const tabs: RunTab[] = [];
    for (const t of opts.tabs.tabs().tabs) {
      const session = sessions.get(t.id);
      const sessionId = session?.controller.sessionId;
      const m = meta.get(t.id);
      // A tab with no history at all (untouched, or a failed resume's fallback) has nothing to
      // restore. A cleared tab still holds its earlier sessions, so it stays.
      if (!session || sessionId === undefined) continue;
      if (!session.controller.resumable && !m?.earlier.length) continue;
      tabs.push({
        sessionId,
        ...(session.localModel !== undefined ? { localModel: session.localModel } : {}),
        ...(session.localModel === undefined && session.controller.model !== undefined
          ? { model: session.controller.model }
          : {}),
        earlier: m?.earlier ?? [],
        lastActiveAt: m?.lastActiveAt ?? 0,
        ...(m?.carried.length ? { carried: m.carried } : {}),
        ...(m?.context ? { context: m.context } : {}),
      });
    }
    opts.runs.sync(tabs);
  };

  const touchActive = () => {
    const id = opts.tabs.tabs().activeId;
    const m = id === undefined ? undefined : meta.get(id);
    if (m) m.lastActiveAt = opts.now();
    sync();
  };

  return { meta, sync, touchActive };
}
