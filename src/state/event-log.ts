import type { RigEvent, RigEventBody } from "./events.ts";

export type EventListener = (batch: readonly RigEvent[]) => void;

/** In-memory, append-only log for one tab. Listeners get each appended batch once. */
export interface EventLog {
  append(body: RigEventBody): RigEvent;
  appendAll(bodies: readonly RigEventBody[]): RigEvent[];
  all(): readonly RigEvent[];
  subscribe(listener: EventListener): () => void;
}

export interface EventLogOptions {
  now?: () => number;
  /** Keep only the newest `keep` events (seq keeps counting; listeners still get every batch). Unset: keep all. */
  keep?: number;
}

export function createEventLog(opts: EventLogOptions = {}): EventLog {
  const now = opts.now ?? Date.now;
  const events: RigEvent[] = [];
  let seq = 0;
  const listeners = new Set<EventListener>();

  const appendAll = (bodies: readonly RigEventBody[]): RigEvent[] => {
    if (bodies.length === 0) return [];
    const batch = bodies.map((body) => ({ ...body, seq: ++seq, at: now() }) as RigEvent);
    events.push(...batch);
    if (opts.keep !== undefined && events.length > opts.keep) {
      events.splice(0, events.length - opts.keep);
    }

    // Every listener runs even if one throws; the first error is rethrown afterwards.
    let firstError: unknown;
    for (const listener of [...listeners]) {
      try {
        listener(batch);
      } catch (error) {
        firstError ??= error;
      }
    }
    if (firstError !== undefined) throw firstError;
    return batch;
  };

  return {
    append: (body) => appendAll([body])[0] as RigEvent,
    appendAll,
    all: () => events.slice(),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
