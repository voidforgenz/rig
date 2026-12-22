import type { RigEvent } from "./events.ts";
import { initialTranscript, reduceTranscript, type TranscriptState } from "./transcript.ts";

export type SubagentStatus = "running" | "done" | "failed";

export interface SubagentEntry {
  /** The child's own ACP session id (native subagent session). */
  sessionId: string;
  parentSessionId?: string;
  parentToolUseId?: string;
  title?: string;
  agentType?: string;
  status: SubagentStatus;
  stopReason?: string;
  startedAt: number;
  endedAt?: number;
  lastToolTitle?: string;
  lastToolCallId?: string;
  /** What the parent asked it to do, and what it handed back. */
  task?: string;
  result?: string;
  /** The peek transcript. */
  transcript: TranscriptState;
}

export interface SubagentsState {
  mainSessionId: string;
  byId: Record<string, SubagentEntry>;
  /** Child session ids in first-seen order. */
  order: string[];
}

export function initialSubagents(mainSessionId: string): SubagentsState {
  return { mainSessionId, byId: {}, order: [] };
}

export function reduceSubagents(state: SubagentsState, event: RigEvent): SubagentsState {
  if (!("sessionId" in event) || event.sessionId === undefined) return state;
  const main = state.mainSessionId;
  if (event.type === "session_reset")
    return event.sessionId === main ? initialSubagents(main) : state;

  if (event.type === "subagent") {
    return update(state, event.childSessionId, event.at, (entry) => {
      const status: SubagentStatus =
        event.state === "running"
          ? "running"
          : event.stopReason === undefined || event.stopReason === "end_turn"
            ? "done"
            : "failed";
      const next: SubagentEntry = { ...entry, parentSessionId: event.sessionId, status };
      if (event.title !== undefined) next.title = event.title;
      if (event.agentType !== undefined) next.agentType = event.agentType;
      if (event.stopReason !== undefined) next.stopReason = event.stopReason;
      if (status !== "running" && entry.endedAt === undefined) next.endedAt = event.at;
      return next;
    });
  }

  if (event.type === "session_message") {
    const { senderSessionId: sender, recipientSessionId: recipient, text } = event;
    const recipientParent = state.byId[recipient]?.parentSessionId;
    if (recipient !== main && (recipientParent === sender || sender === main)) {
      return update(state, recipient, event.at, (entry) => ({ ...entry, task: text }));
    }
    if (sender !== main)
      return update(state, sender, event.at, (entry) => ({ ...entry, result: text }));
    return state;
  }

  if (event.sessionId === main) return state;

  return update(state, event.sessionId, event.at, (entry) => {
    const next: SubagentEntry = { ...entry, transcript: reduceTranscript(entry.transcript, event) };
    if ("parentToolUseId" in event && event.parentToolUseId !== undefined) {
      next.parentToolUseId = event.parentToolUseId;
    }
    if (event.type === "tool_call" && event.title !== undefined) {
      next.lastToolTitle = event.title;
      next.lastToolCallId = event.toolCallId;
    }
    return next;
  });
}

function update(
  state: SubagentsState,
  id: string,
  at: number,
  change: (entry: SubagentEntry) => SubagentEntry,
): SubagentsState {
  const existing = state.byId[id];
  const entry = existing ?? {
    sessionId: id,
    status: "running",
    startedAt: at,
    transcript: initialTranscript(id),
  };
  return {
    ...state,
    byId: { ...state.byId, [id]: change(entry) },
    order: existing ? state.order : [...state.order, id],
  };
}
