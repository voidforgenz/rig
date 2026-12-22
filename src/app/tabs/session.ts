/** Builds the session behind a tab: its log, adapter, observer, watchers and view. */
import { homedir } from "node:os";
import { createNoProgressWatchdog } from "../../detectors/no-progress.ts";
import { createObserver } from "../../observer/observer.ts";
import {
  createRigLogWriter,
  readRigLog,
  restoreEvent,
  restoreObserver,
  restorePlan,
} from "../../persist/rig-log.ts";
import { createSessionController } from "../../session/controller.ts";
import { createLocalContextWatch } from "../../session/local-context.ts";
import { createEventLog } from "../../state/event-log.ts";
import { createSessionView, type SessionView } from "../../ui/session-view.ts";
import { type TurnParts, watchTurns } from "./turn-watch.ts";
import { type TabManagerOptions, type TabSession, tabOfLog } from "./types.ts";

export interface SessionParts extends TurnParts {
  /** What a tab is doing before it can answer. */
  setProgress(tabId: string, text: string | undefined): void;
  /** Observers wait while local tabs work. */
  observersPaused(): boolean;
  onLocalTurnEnd(): void;
}

/** `localModel` makes it a local-profile session. Nothing starts until `controller.start()`. */
export function createTabSession(
  opts: TabManagerOptions,
  parts: SessionParts,
  localModel?: string,
): { session: TabSession; view: SessionView } {
  const log = createEventLog();
  const persist = opts.persist;
  const local = localModel === undefined ? undefined : opts.local;
  if (localModel !== undefined && !local) throw new Error("The local profile isn't available.");
  /** Progress for the tab holding this session; nothing once the session has been replaced. */
  const report = (text: string | undefined) => {
    const tabId = tabOfLog(parts.sessions, log);
    if (tabId !== undefined) parts.setProgress(tabId, text);
  };
  const controller = createSessionController({
    log,
    launch: local && localModel !== undefined ? local.launch(localModel) : opts.launch,
    cwd: opts.cwd,
    ...(opts.systemAppend ? { systemAppend: opts.systemAppend } : {}),
    ...(localModel === undefined && opts.pluginDirs ? { pluginDirs: opts.pluginDirs } : {}),
    ...(localModel === undefined && opts.claudeModel !== undefined
      ? { defaultModel: opts.claudeModel }
      : {}),
    ...(opts.onWarn ? { onWarn: opts.onWarn } : {}),
    ...(local && localModel !== undefined
      ? {
          preflight: async (signal: AbortSignal) => {
            try {
              return await local.preflight(localModel, report, signal);
            } finally {
              report(undefined);
            }
          },
          needsClaudeLogin: false,
        }
      : {}),
    ...(persist
      ? {
          restore: (sid: string) => {
            const read = readRigLog(persist.root, sid);
            return [
              restoreEvent(sid, read, log.all()),
              restoreObserver(sid, read),
              restorePlan(sid, read, log.all()),
            ].filter((e) => e !== undefined);
          },
        }
      : {}),
  });
  const writer = persist
    ? createRigLogWriter({
        log,
        root: persist.root,
        ...(persist.onError ? { onError: persist.onError } : {}),
      })
    : undefined;
  const observer = opts.observer
    ? createObserver({ ...opts.observer, log, paused: parts.observersPaused })
    : undefined;
  const localWatchers =
    local && localModel !== undefined
      ? [
          createLocalContextWatch({ log }),
          {
            dispose: log.subscribe((batch) => {
              if (batch.some((e) => e.type === "turn_end")) parts.onLocalTurnEnd();
            }),
          },
          createNoProgressWatchdog({
            log,
            limits: local.limits,
            ...(local.timers ? { timers: local.timers } : {}),
            onStall: (limitMs) =>
              void controller.abortHungTurn(
                `Local model stopped responding after ${Math.round(limitMs / 1000)}s. Alt+M switches model.`,
              ),
          }),
        ]
      : [];
  const finish = watchTurns(opts, parts, { log, controller, localModel });
  const detectors = { cwd: opts.cwd, home: homedir() };
  const view = createSessionView(
    log,
    opts.schedule ? { schedule: opts.schedule, detectors } : { detectors },
  );
  return {
    session: {
      log,
      controller,
      ...(writer ? { writer } : {}),
      ...(observer ? { observer } : {}),
      ...(localModel !== undefined ? { localModel } : {}),
      localWatchers,
      finish,
    },
    view,
  };
}

/** Ends a session and saves what its tab still holds. */
export async function endSession(session: TabSession): Promise<void> {
  session.finish.stop();
  session.observer?.dispose();
  for (const watcher of session.localWatchers) watcher.dispose();
  await session.controller.shutdown();
  await session.writer?.dispose();
}
