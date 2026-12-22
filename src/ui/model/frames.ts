/** The frame counter and the wall clock everything animated or timed reads. */
import { onAnimationTick } from "@opentui/solid";
import { type Accessor, createEffect, createMemo, createSignal, untrack } from "solid-js";
import { type Arrivals, frameRate, noteArrivals } from "../theme/motion.ts";
import type { ActiveSession } from "./active-session.ts";

export interface Frames {
  tick: Accessor<number>;
  clock: Accessor<number>;
  /** Advances both while `rate` says something needs it. */
  run(rate: () => Parameters<typeof frameRate>[0]): void;
}

export function createFrames(now: () => number): Frames {
  const [tick, setTick] = createSignal(0);
  const [clock, setClock] = createSignal(now());
  return {
    tick,
    clock,
    // Spinners need SPIN_FPS. Elapsed times and session health count seconds, so a Rig that isn't
    // spinning but has something to count ticks at 1 fps (an idle one still does after a turn, for
    // session health); with nothing to count it doesn't tick.
    run: (rate) =>
      onAnimationTick(
        () => frameRate(rate()),
        () => {
          setTick((n) => n + 1);
          setClock(now());
        },
      ),
  };
}

/**
 * Per tab: what its transcript has shown. A tab's first sight, and any return to it, takes every
 * key it has as old; only keys appearing while it stays in view, on a ready session (the header's
 * `starting` test), animate.
 */
export function createArrivals(
  active: ActiveSession,
  tick: Accessor<number>,
): Accessor<Arrivals["at"]> {
  const byTab = new Map<string, Arrivals>();
  let shownTab: string | undefined;
  const arrivals = createMemo(() => {
    const id = active.tabs.active()?.id ?? "";
    const keys = active
      .view()
      .transcript()
      .items.map((item) => item.key);
    const session = active.view().info().sessionId;
    const next = noteArrivals(byTab.get(id), keys, untrack(tick), shownTab === id, session);
    shownTab = id;
    byTab.set(id, next);
    return next.at;
  });
  // A closed tab's arrivals go with it.
  createEffect(() => {
    const open = new Set(active.tabs.tabs().tabs.map((tab) => tab.id));
    for (const id of byTab.keys()) if (!open.has(id)) byTab.delete(id);
  });
  return arrivals;
}
