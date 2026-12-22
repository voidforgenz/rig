/** The account's plan limits: the side session's `/usage`, with live updates from any tab on top. */
import { createSignal } from "solid-js";
import type { UsageProbe } from "../../session/usage-probe.ts";
import type { RigEvent } from "../../state/events.ts";
import { initialLimits, reduceLimits, shownLimits } from "../../state/limits.ts";
import type { Limits } from "../../state/usage.ts";
import type { Sessions } from "./types.ts";

/** The side session is asked for `/usage` at most this often. */
export const LIMITS_REFRESH_MS = 60_000;

export interface AccountLimits {
  /** Reactive; undefined until known. */
  shown(): Limits | undefined;
  /** A `rate_limit` event from any tab. */
  onEvent(event: Extract<RigEvent, { type: "rate_limit" }>): void;
  /** See `TabManager.refreshLimits`. */
  refresh(): void;
}

export function createAccountLimits(opts: {
  usage: Pick<UsageProbe, "check"> | undefined;
  sessions: Sessions;
  now(): number;
}): AccountLimits {
  const [state, setState] = createSignal(initialLimits());
  let limitsAskedAt: number | undefined;
  /** Set once an answer has no limits and none was ever seen; a good answer is never replaced by an empty one. */
  let noLimits = false;
  let seenLimits = false;

  const refresh = () => {
    const { usage, sessions, now } = opts;
    if (!usage || noLimits) return;
    if (![...sessions.values()].some((s) => s.localModel === undefined)) return;
    const at = now();
    if (limitsAskedAt !== undefined && at - limitsAskedAt < LIMITS_REFRESH_MS) return;
    limitsAskedAt = at;
    // A failed check (undefined) leaves the last limits; the probe has logged why.
    void usage.check().then((limits) => {
      if (!limits) return;
      if (limits.available) seenLimits = true;
      else if (seenLimits) return;
      else noLimits = true;
      setState((s) => reduceLimits(s, { type: "usage_limits", limits, at: now() }));
    });
  };

  return {
    shown: () => shownLimits(state(), opts.now()),
    onEvent: (event) => void setState((s) => reduceLimits(s, event, opts.now())),
    refresh,
  };
}
