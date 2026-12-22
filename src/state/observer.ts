/** The OBSERVER band's state: the latest overview, its model and age, and status. */
import type { ObserverStatus, RigEvent, RoutingSuggestion } from "./events.ts";

export interface ObserverState {
  sessionId: string;
  status?: ObserverStatus;
  model?: string;
  overview?: string;
  updatedAt?: number;
  /** Child session id -> one line, merged across runs. */
  summaries: Record<string, string>;
  /** The goal and where it stands, from the latest run that had one. */
  recap?: string;
  /** Raised and not yet closed, from the latest run that had them. For reading only. */
  openLoops: string[];
  routing?: RoutingSuggestion;
}

export function initialObserver(sessionId: string): ObserverState {
  return { sessionId, summaries: {}, openLoops: [] };
}

export function reduceObserver(state: ObserverState, event: RigEvent): ObserverState {
  if (event.type === "observer_status") {
    return { ...state, status: event.status, model: event.model };
  }
  if (event.type !== "observer_result" || event.sessionId !== state.sessionId) return state;
  const { routing: _, ...rest } = state;
  const next: ObserverState = {
    ...rest,
    status: "online",
    model: event.model,
    overview: event.overview,
    updatedAt: event.savedAt ?? event.at,
    summaries: { ...state.summaries, ...event.summaries },
    openLoops: event.openLoops ?? state.openLoops,
  };
  if (event.recap !== undefined) next.recap = event.recap;
  return event.routing ? { ...next, routing: event.routing } : next;
}
