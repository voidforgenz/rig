/**
 * No-progress timeout for local-profile turns (hang report anthropics/claude-code#51239).
 * Reads the tab's log. A cold model load plus prefill produces nothing for minutes (126 s
 * measured), so the first output gets its own limit. The adapter leaves a running tool `pending`,
 * which looks the same as a model streaming that tool's input, so an open tool gets a long limit
 * rather than none. Waits on the user never count.
 */
import { realTimers, type Timers } from "../platform/timers.ts";
import type { EventLog } from "../state/event-log.ts";

export interface NoProgressLimits {
  firstOutputMs: number;
  stallMs: number;
  toolMs: number;
}

export function createNoProgressWatchdog(opts: {
  log: EventLog;
  limits: NoProgressLimits;
  /** The limit that ran out. */
  onStall(limitMs: number): void;
  timers?: Timers;
}): { dispose(): void } {
  const { limits } = opts;
  const timers = opts.timers ?? realTimers;
  let timer: unknown;
  let turns = 0;
  let sawOutput = false;
  const openTools = new Set<string>();
  const waits = new Set<string>();

  const disarm = () => {
    if (timer !== undefined) timers.clear(timer);
    timer = undefined;
  };

  const arm = () => {
    disarm();
    if (turns === 0 || waits.size > 0) return;
    const limit =
      openTools.size > 0 ? limits.toolMs : sawOutput ? limits.stallMs : limits.firstOutputMs;
    timer = timers.set(() => {
      timer = undefined;
      opts.onStall(limit);
    }, limit);
  };

  const reset = () => {
    turns = 0;
    sawOutput = false;
    openTools.clear();
    waits.clear();
  };

  const unsubscribe = opts.log.subscribe((events) => {
    for (const e of events) {
      switch (e.type) {
        case "user_prompt":
          turns++;
          break;
        case "prompt_withdrawn":
          turns = Math.max(0, turns - 1);
          break;
        case "turn_end":
        case "prompt_end":
          // A prompt sent now has no end of its own, so the turn's end clears them all.
          turns = e.type === "turn_end" ? 0 : Math.max(0, turns - 1);
          sawOutput = false;
          openTools.clear();
          break;
        case "failure":
          if (e.turnGoesOn) turns = Math.max(0, turns - 1);
          else reset();
          break;
        case "session_reset":
          reset();
          break;
        case "permission_request":
        case "question":
          if (turns > 0) waits.add(e.toolCallId);
          break;
        case "permission_outcome":
        case "question_answer":
          waits.delete(e.toolCallId);
          sawOutput = turns > 0;
          break;
        case "tool_call":
        case "tool_call_update":
          if (turns === 0) continue; // a resume replay
          sawOutput = true;
          if (e.status === "completed" || e.status === "failed") openTools.delete(e.toolCallId);
          else if (e.type === "tool_call") openTools.add(e.toolCallId);
          break;
        case "message_chunk":
        case "subagent":
        case "session_message":
          if (turns > 0) sawOutput = true;
          break;
        default:
          continue;
      }
      arm();
    }
  });

  return {
    dispose() {
      unsubscribe();
      disarm();
    },
  };
}
