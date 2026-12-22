/**
 * The fresh-start offer: when a tab's task list is done, Rig offers to continue in a
 * fresh context. `detectFinish` spots the moment; `reduceFreshStart` follows the offer's phase.
 */

import type { RigEvent } from "./events.ts";
import { isHandoffPrompt } from "./handoff.ts";
import type { PlanEntry } from "./stages.ts";

export interface FinishState {
  sessionId: string;
  entries: PlanEntry[];
  /** The list (its joined contents) already offered for, so it is offered once. */
  offeredFor?: string;
  /** A hidden handoff turn is under way; its end is not a finish. */
  hiding?: boolean;
}

export function initialFinish(sessionId: string): FinishState {
  return { sessionId, entries: [] };
}

export function listKey(entries: PlanEntry[]): string {
  return entries.map((e) => e.content).join("\n");
}

export const allDone = (entries: PlanEntry[]) =>
  entries.length > 0 && entries.every((e) => e.status === "completed");

/** True on the `turn_end` that leaves a non-empty, all-completed list not yet offered for. */
export function detectFinish(
  state: FinishState,
  event: RigEvent,
): { state: FinishState; finished: boolean } {
  const same = { state, finished: false };
  if (!("sessionId" in event) || event.sessionId !== state.sessionId) return same;
  switch (event.type) {
    case "plan": {
      const next = { ...state, entries: event.entries };
      // A restored list that was already done had its offer back then.
      if (event.savedAt !== undefined && allDone(event.entries)) {
        next.offeredFor = listKey(event.entries);
      }
      return { state: next, finished: false };
    }
    case "session_reset":
      return { state: { ...state, entries: [], hiding: false }, finished: false };
    case "user_prompt":
      return { state: { ...state, hiding: isHandoffPrompt(event.text) }, finished: false };
    case "session_ready":
      // A resumed session's list that was already done had its offer back then.
      return allDone(state.entries)
        ? { state: { ...state, offeredFor: listKey(state.entries) }, finished: false }
        : same;
    case "turn_end": {
      if (state.hiding) return { state: { ...state, hiding: false }, finished: false };
      const key = listKey(state.entries);
      if (!allDone(state.entries) || key === state.offeredFor) return same;
      return { state: { ...state, offeredFor: key }, finished: true };
    }
    default:
      return same;
  }
}

export interface FreshStartState {
  sessionId: string;
  phase?: "offered" | "drafted" | "closed";
  draft?: string;
}

export function initialFreshStart(sessionId: string): FreshStartState {
  return { sessionId };
}

export function reduceFreshStart(state: FreshStartState, event: RigEvent): FreshStartState {
  if (event.type !== "fresh_start" || event.sessionId !== state.sessionId) return state;
  return event.draft === undefined
    ? { sessionId: state.sessionId, phase: event.phase }
    : { sessionId: state.sessionId, phase: event.phase, draft: event.draft };
}
