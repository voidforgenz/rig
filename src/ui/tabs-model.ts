/**
 * The tab strip's state: which tabs exist, which is active, their badges and
 * per-tab waiting requests. Every tab's log is reduced here even in the background, so badges and
 * the panel's "Waiting on you" stay live, but only the active tab's view pushes renders.
 */
import { type Accessor, createSignal } from "solid-js";
import type { EventLog } from "../state/event-log.ts";
import type { RigEvent } from "../state/events.ts";
import { DEFAULT_TITLE, initialTabs, reduceTabs, type TabsState } from "../state/tabs.ts";
import { initialWaiting, reduceWaiting, type WaitingState } from "../state/waiting.ts";
import type { SessionView } from "./session-view.ts";

export interface ActiveTab {
  id: string;
  view: SessionView;
}

export interface TabsModel {
  tabs: Accessor<TabsState>;
  waiting: Accessor<Record<string, WaitingState>>;
  active: Accessor<ActiveTab | undefined>;
  /** What a tab is doing before it can answer ("downloading Qwen3.6-35B-A3B 34%"), by tab id. */
  progress: Accessor<Record<string, string>>;
  setProgress(id: string, text: string | undefined): void;
  /** `localModel` makes it a local-profile tab, named after the model. */
  add(id: string, log: EventLog, view: SessionView, localModel?: string): void;
  /** Same tab, new session (/clear, handoff, a local model switch). The old view is disposed. */
  swap(id: string, log: EventLog, view: SessionView, localModel?: string): void;
  remove(id: string): void;
  select(id: string): void;
  selectIndex(index: number): void;
  cycle(step: number): void;
  tabOfSession(sessionId: string): string | undefined;
  /** The short name the UI shows for a local model id. */
  modelName(id: string): string;
  /**
   * Calls `listener` each time a tab's turn ends (turn_end or failure), active or in the
   * background, with that tab's view already folded past it. Returns the unsubscribe.
   */
  onTurnEnd(listener: (tabId: string, view: SessionView) => void): () => void;
}

interface Entry {
  id: string;
  view: SessionView;
  off: () => void;
}

export function createTabsModel(opts: {
  onWaitingStart(tabId: string): void;
  /** Display name for a local model id; the id itself by default. */
  modelName?(id: string): string;
}): TabsModel {
  const modelName = opts.modelName ?? ((id: string) => id);
  const entries = new Map<string, Entry>();
  const [tabs, setTabs] = createSignal<TabsState>(initialTabs());
  const [waiting, setWaiting] = createSignal<Record<string, WaitingState>>({});
  const [active, setActive] = createSignal<ActiveTab>();
  const [progress, setProgressMap] = createSignal<Record<string, string>>({});
  const setProgress = (id: string, text: string | undefined) => {
    const { [id]: current, ...rest } = progress();
    if (current === text) return;
    setProgressMap(text === undefined ? rest : { ...rest, [id]: text });
  };

  const fold = (id: string, events: readonly RigEvent[]) => {
    let t = tabs();
    const before = waiting()[id] ?? initialWaiting();
    let w = before;
    for (const event of events) {
      t = reduceTabs(t, { type: "event", tabId: id, event });
      w = reduceWaiting(w, event);
    }
    if (t !== tabs()) setTabs(t);
    if (w !== before) {
      setWaiting({ ...waiting(), [id]: w });
      if (before.requests.length === 0 && w.requests.length > 0) opts.onWaitingStart(id);
    }
  };

  const turnEndListeners = new Set<(tabId: string, view: SessionView) => void>();

  // The view subscribed to its log when it was created, so it has folded these events already.
  const attach = (id: string, log: EventLog, view: SessionView) => {
    const off = log.subscribe((events) => {
      fold(id, events);
      if (events.some((e) => e.type === "turn_end" || (e.type === "failure" && !e.turnGoesOn))) {
        for (const listener of turnEndListeners) listener(id, view);
      }
    });
    entries.set(id, { id, view, off });
    fold(id, log.all());
  };

  const detach = (id: string) => {
    const entry = entries.get(id);
    entry?.off();
    entry?.view.dispose();
    entries.delete(id);
  };

  /** Marks the active view active and every other one inactive. */
  const sync = () => {
    const id = tabs().activeId;
    for (const entry of entries.values()) entry.view.setActive(entry.id === id);
    const entry = id === undefined ? undefined : entries.get(id);
    setActive(entry ? { id: entry.id, view: entry.view } : undefined);
  };

  const select = (id: string) => {
    if (!entries.has(id)) return;
    setTabs(reduceTabs(tabs(), { type: "select", tabId: id }));
    sync();
  };

  return {
    tabs,
    waiting,
    active,
    progress,
    setProgress,
    add(id, log, view, localModel) {
      if (entries.has(id)) return;
      setTabs(
        reduceTabs(
          tabs(),
          localModel === undefined
            ? { type: "open", tabId: id, title: DEFAULT_TITLE, profile: "default" }
            : {
                type: "open",
                tabId: id,
                title: modelName(localModel),
                profile: "local",
                model: localModel,
              },
        ),
      );
      attach(id, log, view);
      sync();
    },
    swap(id, log, view, localModel) {
      if (!entries.has(id)) return;
      detach(id);
      setTabs(
        reduceTabs(
          tabs(),
          localModel === undefined
            ? { type: "reset", tabId: id }
            : { type: "reset", tabId: id, model: localModel, title: modelName(localModel) },
        ),
      );
      setWaiting({ ...waiting(), [id]: initialWaiting() });
      setProgress(id, undefined);
      attach(id, log, view);
      sync();
    },
    remove(id) {
      if (!entries.has(id)) return;
      detach(id);
      setTabs(reduceTabs(tabs(), { type: "close", tabId: id }));
      const { [id]: _gone, ...rest } = waiting();
      setWaiting(rest);
      setProgress(id, undefined);
      sync();
    },
    select,
    selectIndex(index) {
      const tab = tabs().tabs[index];
      if (tab) select(tab.id);
    },
    cycle(step) {
      const list = tabs().tabs;
      if (list.length === 0) return;
      const at = list.findIndex((t) => t.id === tabs().activeId);
      const next = list[(at + step + list.length) % list.length];
      if (next) select(next.id);
    },
    modelName,
    onTurnEnd(listener) {
      turnEndListeners.add(listener);
      return () => turnEndListeners.delete(listener);
    },
    tabOfSession(sessionId) {
      return tabs().tabs.find((t) => t.sessionId === sessionId)?.id;
    },
  };
}
