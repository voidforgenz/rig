/**
 * Assumptions. Two sources: lines the agent itself starts with `Assumption:` (asked
 * for by a system-prompt append) and the ones the local observer spots. The agent's lines come from
 * its replayed messages, so they need no storage; the observer's are saved with its results.
 */

import type { RigEvent } from "./events.ts";

export const ASSUMPTION_PREFIX = "Assumption:";

export interface AssumptionEntry {
  id: string;
  source: "agent" | "observer";
  text: string;
  /** Ids the row links to: the agent's message, or the observer's cited window ids. */
  cites: string[];
  /** The session the agent line came from (a subagent's for its own lines). */
  sessionId: string;
  at: number;
}

export interface AssumptionsState {
  sessionId: string;
  /** Agent message id -> its text so far (lines can arrive split across chunks). */
  messages: Record<string, { sessionId: string; text: string; at: number }>;
  observed: AssumptionEntry[];
  /** Newest first. */
  items: AssumptionEntry[];
}

/** A line the agent starts with `Assumption:` (list marker and bold allowed); group 1 = the text. */
export const ASSUMPTION_LINE = /^\s*(?:[-*]\s+)?\**Assumption:\**\s*(.*?)\s*$/;

export function initialAssumptions(sessionId: string): AssumptionsState {
  return { sessionId, messages: {}, observed: [], items: [] };
}

export function reduceAssumptions(state: AssumptionsState, event: RigEvent): AssumptionsState {
  switch (event.type) {
    case "message_chunk": {
      if (event.role !== "agent" || event.messageId === undefined) return state;
      const known = state.messages[event.messageId];
      const message = {
        sessionId: event.sessionId,
        text: (known?.text ?? "") + event.text,
        at: known?.at ?? event.at,
      };
      // Only messages with an assumption line are kept once a newer message starts, so the
      // transcript's text isn't held twice.
      const messages = known ? { ...state.messages } : keepRelevant(state.messages);
      messages[event.messageId] = message;
      if (!message.text.includes(ASSUMPTION_PREFIX)) return { ...state, messages };
      return withItems({ ...state, messages });
    }
    case "observer_result": {
      if (event.sessionId !== state.sessionId) return state;
      const seen = new Set(state.observed.map((a) => normalise(a.text)));
      const added: AssumptionEntry[] = [];
      for (const [i, a] of event.assumptions.entries()) {
        const key = normalise(a.text);
        if (key === "" || seen.has(key)) continue;
        seen.add(key);
        added.push({
          id: `observer:${event.seq}:${i}`,
          source: "observer",
          text: a.text,
          cites: a.cites,
          sessionId: event.sessionId,
          at: event.at,
        });
      }
      return added.length === 0
        ? state
        : withItems({ ...state, observed: [...state.observed, ...added] });
    }
    case "session_reset":
      return event.sessionId === state.sessionId ? initialAssumptions(state.sessionId) : state;
    default:
      return state;
  }
}

function keepRelevant(messages: AssumptionsState["messages"]): AssumptionsState["messages"] {
  return Object.fromEntries(
    Object.entries(messages).filter(([, m]) => m.text.includes(ASSUMPTION_PREFIX)),
  );
}

function agentLines(
  messageId: string,
  message: { sessionId: string; text: string; at: number },
): AssumptionEntry[] {
  const out: AssumptionEntry[] = [];
  for (const line of message.text.split("\n")) {
    const text = ASSUMPTION_LINE.exec(line)?.[1];
    if (!text) continue;
    out.push({
      id: `agent:${messageId}:${out.length}`,
      source: "agent",
      text,
      cites: [messageId],
      sessionId: message.sessionId,
      at: message.at,
    });
  }
  return out;
}

/** Everything, newest first; within one message or run, later lines first. */
function withItems(state: AssumptionsState): AssumptionsState {
  const all = [
    ...Object.entries(state.messages).flatMap(([id, m]) => agentLines(id, m)),
    ...state.observed,
  ];
  const items = all
    .map((entry, order) => ({ entry, order }))
    .sort((a, b) => b.entry.at - a.entry.at || b.order - a.order)
    .map((x) => x.entry);
  return { ...state, items };
}

function normalise(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

/** Appended to Claude Code's system prompt (adapter `_meta.systemPrompt.append`). */
export const ASSUMPTION_INSTRUCTION = [
  "When you act on an assumption the user has not confirmed (about intent, scope, data, the",
  `environment or an API), state it on its own line starting with \`${ASSUMPTION_PREFIX}\`.`,
].join(" ");
