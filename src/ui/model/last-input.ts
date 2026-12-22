import type { RunActions } from "../actions.ts";
import type { ActiveSession } from "./active-session.ts";

/**
 * Stamps the active tab as used now, and first adds the recap block when it was left a while.
 * A tab never used has no last input.
 */
export function createLastInput(
  active: ActiveSession,
  actions: Pick<RunActions, "showRecap">,
  now: () => number,
): () => void {
  const at = new Map<string, number>();
  return () => {
    const id = active.tabs.active()?.id;
    if (id === undefined) return;
    actions.showRecap(id, at.get(id), now());
    at.set(id, now());
  };
}
