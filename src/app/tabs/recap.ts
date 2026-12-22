/** The recap block a returning user sees, and the open loops it lists. */
import { writeOpenLoops } from "../../persist/open-loops.ts";
import type { EventLog } from "../../state/event-log.ts";
import { initialObserver, reduceObserver } from "../../state/observer.ts";
import { openLoops, recapBlock, recapKey, shouldShowRecap } from "../../state/recap.ts";
import { initialTasks, reduceTasks } from "../../state/tasks.ts";
import type { IdleCheck, Sessions } from "./types.ts";

/** The session's recap, open loops and adapter title, from its whole log. */
export function recapOf(log: EventLog, sessionId: string) {
  let observer = initialObserver(sessionId);
  let tasks = initialTasks(sessionId);
  let title: string | undefined;
  for (const event of log.all()) {
    observer = reduceObserver(observer, event);
    tasks = reduceTasks(tasks, event);
    if (event.type === "session_info" && event.sessionId === sessionId && event.title)
      title = event.title;
  }
  return { recap: observer.recap, loops: openLoops(tasks.entries, observer.openLoops), title };
}

/** Keeps the session's loops in `.rig/open-loops.md`; returns a warning on a disk error. */
export function saveLoops(
  root: string,
  log: EventLog,
  sessionId: string,
  at: number,
): string | undefined {
  const { recap, loops, title } = recapOf(log, sessionId);
  return writeOpenLoops(root, {
    sessionId,
    at,
    heading: recap || title || "Untitled session",
    loops,
  });
}

export interface Recaps {
  /** See `TabManager.showRecap`. */
  show(tabId: string, force?: boolean | IdleCheck): boolean;
  /** The tab's session was replaced, so its next block counts as new. */
  forget(tabId: string): void;
}

export function createRecaps(sessions: Sessions): Recaps {
  /** Per tab: the key of the recap block last shown. */
  const shownRecap = new Map<string, string>();
  const show = (tabId: string, force?: boolean | IdleCheck): boolean => {
    const session = sessions.get(tabId);
    const sessionId = session?.controller.sessionId;
    if (!session || sessionId === undefined) return false;
    const idle = typeof force === "object" ? force : undefined;
    const lastShownKey = shownRecap.get(tabId);
    // Cheap pre-check, so a keypress doesn't fold the whole log while the user is active. A key
    // that differs from any real one makes shouldShowRecap answer on idleness alone.
    if (idle && !shouldShowRecap({ ...idle, key: "" })) return false;
    const { recap, loops } = recapOf(session.log, sessionId);
    const block = recapBlock(recap, loops);
    if (!block) return false;
    const key = recapKey(block);
    if (
      !shouldShowRecap({
        now: idle?.now ?? 0,
        lastInputAt: idle?.lastInputAt,
        idleMs: idle?.idleMs ?? 0,
        ...(lastShownKey === undefined ? {} : { lastShownKey }),
        key,
      })
    ) {
      return false;
    }
    shownRecap.set(tabId, key);
    session.log.append({
      type: "recap",
      sessionId,
      loops: block.loops,
      ...(block.recap === undefined ? {} : { recap: block.recap }),
    });
    return true;
  };

  return { show, forget: (tabId) => void shownRecap.delete(tabId) };
}
