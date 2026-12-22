import type { RigEvent } from "./events.ts";

export interface WaitingRequest {
  kind: "permission" | "plan" | "question";
  sessionId: string;
  toolCallId: string;
  title: string;
  at: number;
  seq: number;
}

/** Blocking requests for one tab, oldest first; the docked window shows them "1 of N". */
export interface WaitingState {
  requests: WaitingRequest[];
}

export function initialWaiting(): WaitingState {
  return { requests: [] };
}

export function reduceWaiting(state: WaitingState, event: RigEvent): WaitingState {
  switch (event.type) {
    case "permission_request":
      return add(state, {
        kind: event.isPlanApproval ? "plan" : "permission",
        sessionId: event.sessionId,
        toolCallId: event.toolCallId,
        title: event.title,
        at: event.at,
        seq: event.seq,
      });
    case "question":
      return add(state, {
        kind: "question",
        sessionId: event.sessionId,
        toolCallId: event.toolCallId,
        title: event.message,
        at: event.at,
        seq: event.seq,
      });
    case "permission_outcome":
    case "question_answer":
      return remove(state, event.toolCallId);
    case "turn_end":
    case "session_reset":
      // A finished turn, or a restarted session, has nothing left waiting.
      return state.requests.length === 0 ? state : initialWaiting();
    default:
      return state;
  }
}

function add(state: WaitingState, request: WaitingRequest): WaitingState {
  const others = state.requests.filter((r) => r.toolCallId !== request.toolCallId);
  return { requests: [...others, request] };
}

function remove(state: WaitingState, toolCallId: string): WaitingState {
  const requests = state.requests.filter((r) => r.toolCallId !== toolCallId);
  return requests.length === state.requests.length ? state : { requests };
}
