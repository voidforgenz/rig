import type { RigEvent } from "./events.ts";
import type { PlanEntry, Stage } from "./stages.ts";

export interface TasksState {
  sessionId: string;
  entries: PlanEntry[];
  /** Plans started so far: one more each time a plan with open work follows none or a finished one. */
  round: number;
  /** Stages the tab's earlier sessions finished, shown done until this session's items take them. */
  carried: Stage[];
}

export function initialTasks(sessionId: string): TasksState {
  return { sessionId, entries: [], round: 0, carried: [] };
}

const finished = (entries: PlanEntry[]) => entries.every((e) => e.status === "completed");

/** A plan with open work that follows none, or a finished one, starts a round. */
const startsRound = (before: PlanEntry[], next: PlanEntry[]) => finished(before) && !finished(next);

/** The round a run of plans reaches, oldest first: what the reducer counts live. */
export function roundOf(plans: readonly PlanEntry[][]): number {
  let round = 0;
  let before: PlanEntry[] = [];
  for (const next of plans) {
    if (startsRound(before, next)) round += 1;
    before = next;
  }
  return round;
}

export function reduceTasks(state: TasksState, event: RigEvent): TasksState {
  if (!("sessionId" in event) || event.sessionId !== state.sessionId) return state;
  if (event.type === "plan") {
    const round = event.round ?? state.round + (startsRound(state.entries, event.entries) ? 1 : 0);
    return { ...state, entries: event.entries, round };
  }
  if (event.type === "stages_carried") return { ...state, carried: event.stages };
  if (event.type === "session_reset")
    return { ...initialTasks(state.sessionId), carried: state.carried };
  return state;
}
