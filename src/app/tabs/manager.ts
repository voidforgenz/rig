/**
 * Rig's tabs: one session per tab, each with its own adapter process, event log and view. Opening,
 * resuming, closing, /clear and handoff all go through here; what each tab keeps track of is in the
 * files beside this one.
 */
import type { RunTab } from "../../persist/runs.ts";
import { realTimers } from "../../platform/timers.ts";
import { displayNames } from "../../runner/model-id.ts";
import type { RigEventBody } from "../../state/events.ts";
import { handoffPrompt } from "../../state/handoff.ts";
import { doneStages, type Stage } from "../../state/stages.ts";
import { initialTasks, reduceTasks } from "../../state/tasks.ts";
import { createTabsModel, type TabsModel } from "../../ui/tabs-model.ts";
import { AFTER_LOAD_PROBE_DELAY_MS, createContextMeasure } from "./context-measure.ts";
import { createFreshStarts, draftReply } from "./fresh-start.ts";
import { createAccountLimits } from "./limits.ts";
import { createRecaps } from "./recap.ts";
import { createRunRecordSync, latestTab } from "./run-record.ts";
import { createTabSession, endSession } from "./session.ts";
import type { OpenOptions, Sessions, TabManager, TabManagerOptions, TabSession } from "./types.ts";

/** Observers wait this long after a local turn, so back-to-back turns skip a swap. */
export const LOCAL_YIELD_MS = 2 * 60_000;

/** The stages a session's todo strip shows done, from its whole log. */
function stripDone(session: TabSession, sessionId: string): Stage[] {
  let tasks = initialTasks(sessionId);
  for (const event of session.log.all()) tasks = reduceTasks(tasks, event);
  return doneStages(tasks.entries, tasks.carried);
}

/**
 * A saved local tab whose model isn't configured any more (a model id from before `local.models`,
 * or one dropped from it) reopens on the first configured model, with a notice
 * naming the old one.
 */
function remapLocal(
  tab: RunTab,
  configured: readonly string[],
  nameOf: (model: string) => string,
): { localModel?: string; notices: string[] } {
  const first = configured[0];
  if (tab.localModel === undefined) return { notices: [] };
  if (first === undefined || configured.includes(tab.localModel)) {
    return { localModel: tab.localModel, notices: [] };
  }
  return {
    localModel: first,
    notices: [
      `This tab was on ${tab.localModel}, which isn't in local.models. Reopened on ${nameOf(first)}.`,
    ],
  };
}

export function createTabManager(opts: TabManagerOptions): TabManager {
  const sessions: Sessions = new Map();
  const names = displayNames(opts.local?.models ?? []);
  const baseModel = createTabsModel({
    onWaitingStart: opts.onWaitingStart,
    modelName: (id) => names.get(id) ?? displayNames([id]).get(id) ?? id,
  });
  const now = opts.now ?? Date.now;
  /** When a local tab last ran a turn (any tab in this window), for the yield rule. */
  let lastLocalTurnAt: number | undefined;
  let next = 1;
  const record = createRunRecordSync({
    runs: opts.runs,
    onSessions: opts.onSessions,
    sessions,
    tabs: baseModel,
    now,
  });
  const { meta } = record;
  const limits = createAccountLimits({ usage: opts.usage, sessions, now });
  const context = createContextMeasure({
    probe: opts.context,
    sessions,
    cwd: opts.cwd,
    now,
    timers: opts.contextTimers ?? realTimers,
  });
  const recaps = createRecaps(sessions);
  const freshStarts = createFreshStarts(sessions);

  /** The model the UI drives: selecting a tab (by id, index or cycling) stamps `lastActiveAt`. */
  const model: TabsModel = {
    ...baseModel,
    select(id) {
      baseModel.select(id);
      record.touchActive();
    },
    selectIndex(index) {
      baseModel.selectIndex(index);
      record.touchActive();
    },
    cycle(step) {
      baseModel.cycle(step);
      record.touchActive();
    },
  };

  /**
   * Observers wait while a local tab runs a turn and for two minutes after
   * the last one, so back-to-back local turns never pay a model swap.
   */
  const yieldToLocal = () =>
    model.tabs().tabs.some((t) => t.profile === "local" && t.status === "running") ||
    (lastLocalTurnAt !== undefined && now() - lastLocalTurnAt < LOCAL_YIELD_MS);

  const newSession = (localModel?: string) =>
    createTabSession(
      opts,
      {
        sessions,
        limits,
        context,
        record,
        freshStarts,
        now,
        setProgress: baseModel.setProgress,
        observersPaused: yieldToLocal,
        onLocalTurnEnd: () => {
          lastLocalTurnAt = now();
        },
      },
      localModel,
    );

  /** `before` goes into the new log ahead of the session's start (a restored context reading). */
  const open = async (
    { notices = [], local, ...options }: OpenOptions = {},
    before: RigEventBody[] = [],
  ) => {
    const id = `tab-${next++}`;
    const { session, view } = newSession(local?.model);
    sessions.set(id, session);
    meta.set(id, { earlier: [], lastActiveAt: now(), carried: [] });
    baseModel.add(id, session.log, view, local?.model);
    session.log.appendAll([
      ...notices.map((message): RigEventBody => ({ type: "notice", message })),
      ...before,
    ]);
    await session.controller.start(options);
    record.sync();
    // A resumed session is measured a while after it is ready; a new one after its first turn.
    if (options.resumeSessionId !== undefined && session.controller.resumable)
      context.request(id, AFTER_LOAD_PROBE_DELAY_MS);
    return id;
  };

  /**
   * A fresh session in the tab, on the same profile and model. A handoff (`carry`) keeps the stages
   * the old session's strip showed done; /clear starts the strip empty.
   */
  const replace = async (tabId: string, carry: boolean) => {
    const old = sessions.get(tabId);
    if (!old) return undefined;
    const oldSid = old.controller.sessionId;
    const carried = carry && oldSid !== undefined ? stripDone(old, oldSid) : [];
    const { session, view } = newSession(old.localModel);
    sessions.set(tabId, session);
    recaps.forget(tabId);
    freshStarts.drop(tabId);
    baseModel.swap(tabId, session.log, view, old.localModel);
    const m = meta.get(tabId);
    // Only a session with history is worth reaching again; an empty one would list an empty run.
    if (m && oldSid !== undefined && old.controller.resumable) m.earlier = [oldSid, ...m.earlier];
    // The new session starts empty: the old reading would be the wrong session's.
    if (m) {
      delete m.context;
      m.handedOff = carry;
    }
    context.reset(tabId);
    const keep = old.localModel === undefined ? old.controller.model : undefined;
    await Promise.all([
      endSession(old),
      session.controller.start(keep === undefined ? {} : { model: keep }),
    ]);
    carryStages(tabId, session, carried);
    record.sync();
    return session.controller;
  };

  /** Lights `stages` on the tab's new session's todo strip and remembers them for the run record. */
  const carryStages = (tabId: string, session: TabSession, stages: Stage[]) => {
    const m = meta.get(tabId);
    if (m) m.carried = stages;
    const sid = session.controller.sessionId;
    if (sid === undefined || stages.length === 0) return;
    session.log.append({ type: "stages_carried", sessionId: sid, stages });
  };

  /**
   * No history: never resumed and never prompted (a resume replays turns, it sends none), and no
   * earlier sessions (a cleared tab keeps those, so a restore must not swap over it).
   */
  const pristine = (tabId: string | undefined) => {
    const session = tabId === undefined ? undefined : sessions.get(tabId);
    return (
      session !== undefined &&
      !session.controller.resumable &&
      !meta.get(tabId ?? "")?.earlier.length
    );
  };

  /** Resumes a recorded tab: into `into` (a pristine tab, swapped in place) or a new tab. */
  const bringBack = async (saved: RunTab, into?: string): Promise<string> => {
    const { localModel, notices } = remapLocal(
      saved,
      opts.local?.models ?? [],
      baseModel.modelName,
    );
    const tab = localModel === undefined ? saved : { ...saved, localModel };
    const existing = baseModel.tabOfSession(tab.sessionId);
    if (existing) {
      model.select(existing);
      return existing;
    }
    // The resume replay sends no usage, so the saved reading goes in first: the HUD shows it at
    // once and the session's first live `usage` replaces it.
    const savedReading: RigEventBody[] = tab.context
      ? [{ type: "context_restored", sessionId: tab.sessionId, ...tab.context }]
      : [];
    let id: string;
    if (into !== undefined) {
      const old = sessions.get(into);
      const { session, view } = newSession(tab.localModel);
      sessions.set(into, session);
      recaps.forget(into);
      freshStarts.drop(into);
      context.reset(into);
      baseModel.swap(into, session.log, view, tab.localModel);
      session.log.appendAll([
        ...notices.map((message): RigEventBody => ({ type: "notice", message })),
        ...savedReading,
      ]);
      await Promise.all([
        old ? endSession(old) : undefined,
        session.controller.start({
          resumeSessionId: tab.sessionId,
          ...(tab.model === undefined ? {} : { model: tab.model }),
        }),
      ]);
      if (session.controller.resumable) context.request(into, AFTER_LOAD_PROBE_DELAY_MS);
      id = into;
    } else {
      id = await open(
        {
          resumeSessionId: tab.sessionId,
          ...(tab.model === undefined ? {} : { model: tab.model }),
          ...(tab.localModel === undefined ? {} : { local: { model: tab.localModel }, notices }),
        },
        savedReading,
      );
    }
    // A live reading seen during the start or replay is fresher than the saved one.
    const reading = meta.get(id)?.context ?? tab.context;
    meta.set(id, {
      earlier: [...tab.earlier],
      lastActiveAt: tab.lastActiveAt,
      carried: [],
      ...(reading ? { context: reading } : {}),
    });
    const restored = sessions.get(id);
    if (restored) carryStages(id, restored, tab.carried ?? []);
    record.sync();
    recaps.show(id, true);
    return id;
  };

  return {
    model,
    open,
    async resume(sessionId) {
      const existing = baseModel.tabOfSession(sessionId);
      if (existing) {
        model.select(existing);
        return existing;
      }
      const activeModel = sessions.get(model.active()?.id ?? "")?.localModel;
      return open(
        activeModel === undefined
          ? { resumeSessionId: sessionId }
          : { resumeSessionId: sessionId, local: { model: activeModel } },
      );
    },
    async close(tabId) {
      const session = sessions.get(tabId);
      if (!session) return;
      sessions.delete(tabId);
      meta.delete(tabId);
      recaps.forget(tabId);
      freshStarts.drop(tabId);
      context.forget(tabId);
      const wasActive = baseModel.active()?.id === tabId;
      baseModel.remove(tabId);
      // The last tab closing is the quit path: the run keeps the tabs it had.
      if (sessions.size > 0) {
        if (wasActive) record.touchActive();
        else record.sync();
      }
      await endSession(session);
      if (sessions.size === 0) opts.onEmpty();
    },
    async clear(tabId) {
      await replace(tabId, false);
    },
    async handoffDraft(tabId) {
      const session = sessions.get(tabId);
      return session ? (await draftReply(session, handoffPrompt([]))).draft : "";
    },
    async continueWith(tabId, draft) {
      const controller = await replace(tabId, true);
      if (controller?.status === "ready") await controller.prompt(draft);
    },
    async switchLocalModel(tabId, localModel) {
      const old = sessions.get(tabId);
      if (old?.localModel === undefined) return;
      const resumeSessionId = old.controller.resumable ? old.controller.sessionId : undefined;
      const { session, view } = newSession(localModel);
      sessions.set(tabId, session);
      recaps.forget(tabId);
      freshStarts.drop(tabId);
      baseModel.swap(tabId, session.log, view, localModel);
      // The old adapter is gone before the session is reopened: one writer per session file.
      await endSession(old);
      await session.controller.start(resumeSessionId ? { resumeSessionId } : {});
      record.sync();
    },
    async restoreTab(tab) {
      const active = baseModel.active()?.id;
      return bringBack(tab, pristine(active) ? active : undefined);
    },
    async restoreRun(run) {
      let into = baseModel.active()?.id;
      // A pristine tab already holding one of the run's sessions must stay as it is.
      if (!pristine(into) || run.tabs.some((t) => baseModel.tabOfSession(t.sessionId) === into))
        into = undefined;
      // Each tab has its own adapter, so they start together. bringBack adds its tab before its
      // first await, so the tabs still appear in record order.
      const pending: Promise<unknown>[] = [];
      for (const tab of run.tabs) {
        if (baseModel.tabOfSession(tab.sessionId)) {
          pending.push(bringBack(tab));
          continue;
        }
        // One tab failing to come back must not stop the rest.
        pending.push(bringBack(tab, into).catch(() => undefined));
        into = undefined;
      }
      await Promise.all(pending);
      const latest = latestTab(run);
      const id = latest === undefined ? undefined : baseModel.tabOfSession(latest.sessionId);
      if (id) model.select(id);
      return id;
    },
    showRecap: recaps.show,
    offerFreshStart: freshStarts.offer,
    cancelDraft: freshStarts.cancelDraft,
    closeFreshStart: freshStarts.close,
    runId: () => opts.runs?.id,
    limits: limits.shown,
    refreshLimits: limits.refresh,
    breakdown: context.breakdown,
    controller: (tabId) => sessions.get(tabId)?.controller,
    log: (tabId) => sessions.get(tabId)?.log,
    controllers: () => [...sessions.values()].map((s) => s.controller),
    async flush() {
      await Promise.all([...sessions.values()].map((s) => s.writer?.flush()));
    },
  };
}
