/** Each Claude tab's `/context` breakdown, measured on the side adapter and kept out of its log. */
import { createSignal } from "solid-js";
import type { Timers } from "../../platform/timers.ts";
import type { ContextProbe } from "../../session/context-probe.ts";
import type { ContextBreakdown } from "../../state/context.ts";
import type { Sessions } from "./types.ts";

/**
 * A tab's context is measured at most this often; asks inside the window collapse into one
 * measure at its end.
 */
export const CONTEXT_PROBE_MS = 120_000;

/**
 * The measure after a load (resume, restore, /reload) waits this long first: a cold side adapter's
 * fork made at once is the one a quit or /reload most often catches in flight.
 */
export const AFTER_LOAD_PROBE_DELAY_MS = 15_000;

export interface ContextMeasure {
  /** Reactive. */
  breakdown(tabId: string): ContextBreakdown | undefined;
  request(tabId: string, delayMs?: number): void;
  reset(tabId: string): void;
  /** The tab closed. */
  forget(tabId: string): void;
}

export function createContextMeasure(opts: {
  probe: Pick<ContextProbe, "measure"> | undefined;
  sessions: Sessions;
  cwd: string;
  now(): number;
  timers: Timers;
}): ContextMeasure {
  const { sessions, now, timers } = opts;
  /** Per tab: the last probe result, kept outside the event log. */
  const [breakdowns, setBreakdowns] = createSignal<Record<string, ContextBreakdown>>({});
  /** Per tab: when its context was last measured, and the deferred measure waiting for the window. */
  const probes = new Map<string, { lastAt?: number; deferred?: unknown }>();

  const setBreakdown = (tabId: string, value: ContextBreakdown | undefined) =>
    setBreakdowns((all) => {
      const { [tabId]: _, ...rest } = all;
      return value ? { ...rest, [tabId]: value } : rest;
    });

  /** The tab's session was replaced or it closed: its breakdown and deferred measure go. */
  const reset = (tabId: string) => {
    const p = probes.get(tabId);
    if (p?.deferred !== undefined) {
      timers.clear(p.deferred);
      delete p.deferred;
    }
    setBreakdown(tabId, undefined);
  };

  /**
   * Measures the tab's session now, if it is an idle Claude session (never mid-turn; a busy tab
   * waits for its next turn end). A result for a session the tab no longer holds is dropped.
   */
  const measure = (tabId: string) => {
    const { probe } = opts;
    const session = sessions.get(tabId);
    const sid = session?.controller.sessionId;
    if (!probe || !session || session.localModel !== undefined || sid === undefined) return;
    if (session.controller.status !== "ready") return;
    const p = probes.get(tabId) ?? {};
    probes.set(tabId, p);
    p.lastAt = now();
    void probe.measure(sid, opts.cwd).then((report) => {
      if (!report || sessions.get(tabId) !== session || session.controller.sessionId !== sid)
        return;
      setBreakdown(tabId, { ...report, at: now() });
    });
  };

  /**
   * Asks for a measure: at once, or once at the end of the tab's window (latest wins). `delayMs`
   * holds it back at least that long (after a load).
   */
  const request = (tabId: string, delayMs = 0) => {
    if (!opts.probe) return;
    const p = probes.get(tabId) ?? {};
    probes.set(tabId, p);
    if (p.deferred !== undefined) return;
    const throttle = p.lastAt === undefined ? 0 : p.lastAt + CONTEXT_PROBE_MS - now();
    const wait = Math.max(throttle, delayMs);
    if (wait <= 0) return measure(tabId);
    p.deferred = timers.set(() => {
      delete p.deferred;
      measure(tabId);
    }, wait);
  };

  return {
    breakdown: (tabId) => breakdowns()[tabId],
    request,
    reset,
    forget(tabId) {
      reset(tabId);
      probes.delete(tabId);
    },
  };
}
