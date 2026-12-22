/** Read receipts: which of the prompts sent Claude Code has read. */
import type { RigEvent } from "./events.ts";
import { isHandoffPrompt } from "./handoff.ts";

export interface ItemTimes {
  startedAt: number;
  endedAt?: number;
  /** A prompt sent in this window, so it has a read receipt; replayed ones have none. */
  sent?: boolean;
  /** When Claude read the prompt. */
  readAt?: number;
}

/** A prompt sent and not read yet. */
export interface UnreadPrompt {
  key: string;
  text: string;
}

/**
 * The prompts read once `text` comes back: that one, and any sent before it. Repeated text is read
 * oldest first. Text that matches none came back changed, so it is the oldest.
 */
export function readBy(unread: readonly UnreadPrompt[], text: string): readonly UnreadPrompt[] {
  const at = unread.findIndex((prompt) => prompt.text === text);
  return unread.slice(0, Math.max(at, 0) + 1);
}

/** The part of the transcript's state receipts are kept in. */
interface ReceiptState {
  sessionId: string;
  hiding: boolean;
  turnKey?: string;
  index: Record<string, number>;
  unread: readonly UnreadPrompt[];
  times: Record<string, ItemTimes>;
}

/**
 * Marks prompts sent and read. Claude Code sends each prompt back as it reads it; a command such as
 * `/context` never comes back, so a turn's first output reads the prompt that opened it, and a turn
 * that ran to its end read them all.
 */
export function stampReceipts<T extends ReceiptState>(next: T, event: RigEvent): T {
  if (!("sessionId" in event) || event.sessionId !== next.sessionId) return next;
  const { unread } = next;
  const mark = (keys: readonly string[], patch: Partial<ItemTimes>) => {
    const times = { ...next.times };
    for (const key of keys) times[key] = { startedAt: event.at, ...times[key], ...patch };
    return times;
  };
  const read = (prompts: readonly UnreadPrompt[]): T =>
    prompts.length === 0
      ? next
      : {
          ...next,
          unread: unread.slice(prompts.length),
          times: mark(
            prompts.map((p) => p.key),
            { readAt: event.at },
          ),
        };
  switch (event.type) {
    case "user_prompt": {
      if (next.hiding) return next;
      const queuedKey = `e${event.queuedSeq}`;
      const key = next.index[queuedKey] === undefined ? `e${event.seq}` : queuedKey;
      return {
        ...next,
        unread: [...unread, { key, text: event.text }],
        times: mark([key], { sent: true }),
      };
    }
    case "prompt_read":
      return isHandoffPrompt(event.text) ? next : read(readBy(unread, event.text));
    case "prompt_withdrawn":
      return { ...next, unread: unread.filter((prompt) => prompt.key !== event.key) };
    case "message_chunk":
    case "tool_call": {
      const byUser = event.type === "message_chunk" && event.role === "user";
      const opened = unread[0]?.key === next.turnKey;
      return !byUser && opened ? read(unread.slice(0, 1)) : next;
    }
    case "turn_end":
      return event.stopReason === "cancelled" ? forgetUnread(next) : read(unread);
    case "failure":
      return event.turnGoesOn ? next : forgetUnread(next);
    default:
      return next;
  }
}

const forgetUnread = <T extends ReceiptState>(state: T): T =>
  state.unread.length === 0 ? state : { ...state, unread: [] };
