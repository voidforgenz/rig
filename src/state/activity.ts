import type { RigEvent } from "./events.ts";

/** Tab-wide activity: when anything last happened, in any session of the tab's log. */
export interface ActivityState {
  lastUpdateAt?: number;
}

export function initialActivity(): ActivityState {
  return {};
}

export function reduceActivity(state: ActivityState, event: RigEvent): ActivityState {
  switch (event.type) {
    case "user_prompt":
    case "message_chunk":
    case "message_image":
    case "tool_call":
    case "tool_call_update":
    case "plan":
    case "usage":
    case "compaction":
    case "subagent":
    case "session_message":
    case "permission_request":
    case "question":
      return { lastUpdateAt: event.at };
    default:
      return state;
  }
}
