import type { RigEvent } from "./events.ts";
import type { WaitingRequest, WaitingState } from "./waiting.ts";

export type Profile = "default" | "local";

export interface Tab {
  id: string;
  title: string;
  profile: Profile;
  /** The local profile's model id (`owner/repo:quant`). */
  model?: string;
  /** The tab's main ACP session, once known. */
  sessionId?: string;
  status: "idle" | "running";
  /** A turn finished while the tab was in the background. */
  unseen: boolean;
}

export interface TabsState {
  tabs: Tab[];
  activeId?: string;
}

export type TabsAction =
  | {
      type: "open";
      tabId: string;
      title: string;
      profile: Profile;
      model?: string;
      sessionId?: string;
    }
  | { type: "close"; tabId: string }
  /** The tab gets a fresh session (/clear, handoff, a local model switch): forget the old one. */
  | { type: "reset"; tabId: string; model?: string; title?: string }
  | { type: "select"; tabId: string }
  | { type: "event"; tabId: string; event: RigEvent };

export type Badge = "permission" | "waiting";

/** A tab's name until the adapter titles the session. */
export const DEFAULT_TITLE = "claude";

export function initialTabs(): TabsState {
  return { tabs: [] };
}

export function reduceTabs(state: TabsState, action: TabsAction): TabsState {
  const index = state.tabs.findIndex((t) => t.id === action.tabId);

  if (action.type === "open") {
    if (index !== -1) return state;
    const tab: Tab = {
      id: action.tabId,
      title: action.title,
      profile: action.profile,
      status: "idle",
      unseen: false,
    };
    if (action.model !== undefined) tab.model = action.model;
    if (action.sessionId !== undefined) tab.sessionId = action.sessionId;
    return { tabs: [...state.tabs, tab], activeId: action.tabId };
  }

  const tab = state.tabs[index];
  if (!tab) return state;

  if (action.type === "reset") {
    const model = action.model ?? tab.model;
    const fresh: Tab = {
      id: tab.id,
      title: action.title ?? model ?? DEFAULT_TITLE,
      profile: tab.profile,
      status: "idle",
      unseen: false,
    };
    if (model !== undefined) fresh.model = model;
    return { ...state, tabs: replace(state.tabs, index, fresh) };
  }

  if (action.type === "select") {
    return { tabs: replace(state.tabs, index, { ...tab, unseen: false }), activeId: tab.id };
  }

  if (action.type === "close") {
    const tabs = state.tabs.filter((t) => t.id !== tab.id);
    if (state.activeId !== tab.id) return { ...state, tabs };
    const neighbour = state.tabs[index + 1] ?? state.tabs[index - 1];
    return neighbour ? { tabs, activeId: neighbour.id } : { tabs };
  }

  const { event } = action;
  switch (event.type) {
    case "session_ready":
      return tab.sessionId ? state : patch(state, index, { sessionId: event.sessionId });
    case "user_prompt":
      return patch(state, index, { status: "running" });
    case "turn_end":
      return patch(state, index, { status: "idle", unseen: state.activeId !== tab.id });
    case "failure":
      if (event.turnGoesOn) return state;
      return tab.status === "idle" ? state : patch(state, index, { status: "idle" });
    case "session_reset":
      return tab.status === "idle" ? state : patch(state, index, { status: "idle" });
    case "session_info":
      if (
        event.title === undefined ||
        (tab.sessionId !== undefined && event.sessionId !== tab.sessionId)
      ) {
        return state;
      }
      return patch(state, index, { title: event.title });
    default:
      return state;
  }
}

/** `permission` outranks `waiting` (a question, plan, or a turn finished while away). */
export function badgeOf(tab: Tab, waiting: WaitingState): Badge | undefined {
  if (waiting.requests.some((r) => r.kind === "permission")) return "permission";
  if (waiting.requests.length > 0 || tab.unseen) return "waiting";
  return undefined;
}

export interface WaitingRow {
  tabId: string;
  tabTitle: string;
  request: WaitingRequest;
}

/** The panel's "Waiting on you": every tab's blocking requests, oldest first. */
export function waitingAcrossTabs(
  state: TabsState,
  waitingByTab: Record<string, WaitingState>,
): WaitingRow[] {
  return state.tabs
    .flatMap((tab) =>
      (waitingByTab[tab.id]?.requests ?? []).map((request) => ({
        tabId: tab.id,
        tabTitle: tab.title,
        request,
      })),
    )
    .sort((a, b) => a.request.at - b.request.at);
}

function patch(state: TabsState, index: number, change: Partial<Tab>): TabsState {
  const tab = state.tabs[index] as Tab;
  return { ...state, tabs: replace(state.tabs, index, { ...tab, ...change }) };
}

function replace<T>(items: readonly T[], index: number, item: T): T[] {
  const next = items.slice();
  next[index] = item;
  return next;
}
