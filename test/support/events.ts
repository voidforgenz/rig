import type { RigEvent, RigEventBody } from "../../src/state/events.ts";

/** Stamps bodies with seq/at the way EventLog does, for feeding reducers directly. */
export function stamp(bodies: readonly RigEventBody[], start = 1, at = 1000): RigEvent[] {
  return bodies.map((b, i) => ({ ...b, seq: start + i, at: at + i * 1000 }));
}
