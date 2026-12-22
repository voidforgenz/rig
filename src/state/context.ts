import type { ContextReport } from "./context-report.ts";
import type { RigEvent } from "./events.ts";

/** A tab's last `/context` probe result and when it landed (outside the event log). */
export type ContextBreakdown = ContextReport & { at: number };

export interface ContextState {
  sessionId: string;
  used?: number;
  size?: number;
  /** used / size * 100, unrounded. */
  percent?: number;
  /** As reported by the adapter on the latest usage update that carried one. */
  cost?: { amount: number; currency: string };
  model?: string;
  lastCompaction?: { preTokens: number; postTokens: number; at: number };
  /** The local profile: `size` comes from the runner preset, never from usage updates. */
  local?: boolean;
}

export function initialContext(sessionId: string): ContextState {
  return { sessionId };
}

export function reduceContext(state: ContextState, event: RigEvent): ContextState {
  if (!("sessionId" in event) || event.sessionId !== state.sessionId) return state;

  if (event.type === "usage") {
    const next: ContextState = { ...state, used: event.used };
    if (!state.local) next.size = event.size;
    if (event.cost !== undefined) next.cost = event.cost;
    if (event.model !== undefined) next.model = event.model;
    return withPercent(next);
  }
  // A saved reading only fills a state no live reading has reached.
  if (event.type === "context_restored") {
    if (state.used !== undefined) return state;
    const next: ContextState = { ...state, used: event.used };
    if (!state.local) next.size = event.size;
    if (event.model !== undefined) next.model = event.model;
    return withPercent(next);
  }
  if (event.type === "context_size") {
    const next: ContextState = { ...state, local: true };
    if (event.size === null) delete next.size;
    else next.size = event.size;
    return withPercent(next);
  }
  if (event.type === "session_reset") return initialContext(state.sessionId);
  if (event.type === "compaction") {
    return {
      ...state,
      lastCompaction: { preTokens: event.preTokens, postTokens: event.postTokens, at: event.at },
    };
  }
  return state;
}

/**
 * The context reading the HUD shows: the usage reading (live or restored), or, only when there is
 * none, the probe's tokens line.
 */
export function hudContext(
  state: ContextState,
  breakdown: Pick<ContextBreakdown, "used" | "size"> | undefined,
): { used: number | undefined; size: number | undefined; percent: number | undefined } {
  const from =
    state.used === undefined && breakdown
      ? withPercent({ sessionId: state.sessionId, used: breakdown.used, size: breakdown.size })
      : state;
  return { used: from.used, size: from.size, percent: from.percent };
}

function withPercent(state: ContextState): ContextState {
  const { percent: _, ...next } = state;
  return state.used !== undefined && state.size !== undefined && state.size > 0
    ? { ...next, percent: (state.used / state.size) * 100 }
    : next;
}
