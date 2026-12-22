/**
 * One tab's observer: reads the tab's log and appends `observer_result` /
 * `observer_status` events. It runs after QUIET_MS with no new activity, or at once after
 * BATCH_ITEMS new items; never per token. At most one request is in flight; activity during a run
 * queues one rerun. It sends nothing until the runner is ready; a failed request keeps the last
 * result, shows "retrying" and backs off (5 s, 15 s, then every 60 s); while a local-profile turn
 * runs it waits. Its output is only ever appended to the log: it never reaches a prompt.
 */
import { realTimers, type Timers } from "../platform/timers.ts";
import type { ChatRequest } from "../runner/client.ts";
import type { Runner } from "../runner/runner.ts";
import type { EventLog } from "../state/event-log.ts";
import type { ObserverStatus, RigEvent } from "../state/events.ts";
import { OUTPUT_JSON_SCHEMA, parseObserverOutput } from "./output.ts";
import { OBSERVER_SYSTEM, observerUserMessage } from "./prompt.ts";
import { buildWindow, type ObserverWindow } from "./window.ts";

export const QUIET_MS = 5_000;
export const BATCH_ITEMS = 30;
export const BACKOFF_MS = [5_000, 15_000, 60_000] as const;

export interface ObserverOptions {
  log: EventLog;
  runner: Pick<Runner, "state" | "subscribe" | "client" | "alias">;
  /** The observer's model id (`owner/repo:quant`); requests use its alias. */
  model: string;
  /** True while a local-profile turn runs in any tab; the tab manager supplies it. */
  paused?: () => boolean;
  timers?: Timers;
  /** `observer.open_loops`: false keeps the loops out of every result (the observer still runs). */
  openLoops?: boolean;
  /** Unusable replies, for the debug log. */
  onSkip?: (reason: string) => void;
}

export interface Observer {
  dispose(): void;
}

/** What counts as new activity: one per item, so a streamed message counts once. */
const ACTIVITY = new Set([
  "user_prompt",
  "tool_call",
  "subagent",
  "session_message",
  "permission_request",
  "question",
  "turn_end",
]);

export function createObserver(opts: ObserverOptions): Observer {
  const { log, model } = opts;
  const timers = opts.timers ?? realTimers;
  const paused = opts.paused ?? (() => false);
  let main: string | undefined;
  const seenMessages = new Set<string>();
  let fresh = 0;
  let quiet: unknown;
  let retry: unknown;
  let failures = 0;
  let inFlight = false;
  let rerun = false;
  let status: ObserverStatus | undefined;
  let disposed = false;
  /** A trigger arrived before the runner was ready; the runner becoming ready replays it. */
  let waitingForRunner = false;

  const setStatus = (next: ObserverStatus) => {
    if (status === next) return;
    status = next;
    log.append({ type: "observer_status", model, status: next });
  };

  const isActivity = (e: RigEvent) => {
    if (e.type === "message_chunk") {
      const key = e.messageId ?? `seq${e.seq}`;
      if (seenMessages.has(key)) return false;
      seenMessages.add(key);
      return true;
    }
    return ACTIVITY.has(e.type);
  };

  const trigger = () => {
    if (quiet !== undefined) timers.clear(quiet);
    quiet = undefined;
    if (disposed || main === undefined) return;
    if (inFlight) {
      rerun = true;
      return;
    }
    if (opts.runner.state().phase !== "ready") {
      waitingForRunner = true;
      return;
    }
    if (paused()) {
      setStatus("paused");
      quiet = timers.set(trigger, QUIET_MS);
      return;
    }
    if (status === "paused") setStatus("online");
    void run(main);
  };

  /** The latest result's open loops (a restored one counts): the next run starts from them. */
  const previousLoops = (sessionId: string): string[] => {
    for (const e of log.all().toReversed()) {
      if (e.type === "observer_result" && e.sessionId === sessionId && e.openLoops !== undefined) {
        return e.openLoops;
      }
    }
    return [];
  };

  const run = async (sessionId: string) => {
    fresh = 0;
    const window = buildWindow(log.all(), sessionId);
    if (window.lines.length === 0) return;
    inFlight = true;
    try {
      const reply = await opts.runner
        .client()
        .chat(observerRequest(window, opts.runner.alias(model), previousLoops(sessionId)));
      if (disposed) return;
      failures = 0;
      if (status === "retrying") setStatus("online");
      const parsed = parseObserverOutput(reply, window);
      if (!parsed.ok) {
        opts.onSkip?.(parsed.reason);
        return;
      }
      status = "online";
      const { routing, ...value } = parsed.value;
      log.append({
        type: "observer_result",
        sessionId,
        model,
        ...value,
        ...(opts.openLoops === false ? { openLoops: [] } : {}),
        ...(routing ? { routing } : {}),
      });
    } catch (error) {
      if (disposed) return;
      // llama-server answers a poisoned model with 500 "Compute error."; that is a failed request
      // like any other, so it retries (no special reload logic). The text goes to the debug log only.
      failures++;
      opts.onSkip?.(`request failed: ${error instanceof Error ? error.message : String(error)}`);
      setStatus("retrying");
      const wait = BACKOFF_MS[Math.min(failures, BACKOFF_MS.length) - 1] ?? QUIET_MS;
      retry = timers.set(() => {
        retry = undefined;
        trigger();
      }, wait);
    } finally {
      inFlight = false;
      if (rerun && !disposed) {
        rerun = false;
        if (retry === undefined) trigger();
      }
    }
  };

  const unsubscribeRunner = opts.runner.subscribe((state) => {
    if (state.phase !== "ready" || !waitingForRunner) return;
    waitingForRunner = false;
    if (retry === undefined) trigger();
  });

  const unsubscribe = log.subscribe((events) => {
    let active = false;
    for (const e of events) {
      if (e.type === "session_ready") main = e.sessionId;
      else if (isActivity(e)) {
        fresh++;
        active = true;
      }
    }
    // During a backoff the retry timer runs the next request.
    if (!active || retry !== undefined) return;
    if (fresh >= BATCH_ITEMS) return trigger();
    if (quiet !== undefined) timers.clear(quiet);
    quiet = timers.set(trigger, QUIET_MS);
  });

  return {
    dispose() {
      disposed = true;
      unsubscribe();
      unsubscribeRunner();
      if (quiet !== undefined) timers.clear(quiet);
      if (retry !== undefined) timers.clear(retry);
    },
  };
}

/** Exactly what is sent for a window; the eval (`bun run eval:observer`) sends the same. */
export function observerRequest(
  window: ObserverWindow,
  model: string,
  previousLoops: string[],
): ChatRequest {
  return {
    model,
    system: OBSERVER_SYSTEM,
    user: observerUserMessage(window, previousLoops),
    format: OUTPUT_JSON_SCHEMA,
  };
}
