import type {
  FailureKind,
  ImageRef,
  PermissionOption,
  Question,
  RestoredItem,
  RigEvent,
  RigEventBody,
  ToolContent,
  ToolFields,
  ToolStatus,
} from "./events.ts";
import { isHandoffPrompt } from "./handoff.ts";
import { type Reaction, splitReaction } from "./reactions.ts";
import { type ItemTimes, stampReceipts, type UnreadPrompt } from "./receipts.ts";

export type TranscriptItem =
  | {
      kind: "user" | "agent" | "thought";
      key: string;
      messageId?: string;
      text: string;
      /** A prompt waiting for the session to start. */
      queued?: boolean;
      /** Images sent with a user prompt. */
      images?: ImageRef[];
      /** A user prompt sent while Claude was still working on an earlier one, not one queued at start. */
      midTurn?: true;
      /** Claude's reaction to a user prompt. */
      reaction?: Reaction;
    }
  | {
      kind: "tool";
      key: string;
      toolCallId: string;
      title: string;
      toolName?: string;
      toolKind?: string;
      status: ToolStatus;
      content: ToolContent[];
      rawInput?: unknown;
      rawOutput?: unknown;
    }
  | {
      kind: "permission";
      key: string;
      toolCallId: string;
      title: string;
      toolName?: string;
      toolKind?: string;
      isPlanApproval: boolean;
      options: PermissionOption[];
      content: ToolContent[];
      outcome?: { optionId?: string; label: string; allowed: boolean };
    }
  | {
      kind: "question";
      key: string;
      toolCallId: string;
      message: string;
      questions: Question[];
      /** `unanswered`: restored from a session that ended while it was waiting. */
      answer?: "accept" | "decline" | "cancel" | "unanswered";
    }
  | { kind: "compaction"; key: string; preTokens: number; postTokens: number }
  /** `startKey`: the user row that opened the turn; others sent before it ended came after. */
  | { kind: "turn_end"; key: string; stopReason: string; startKey?: string }
  | { kind: "unrecognised"; key: string; source: string; reason: string }
  | { kind: "notice"; key: string; message: string }
  | { kind: "recap"; key: string; recap?: string; loops: string[] }
  /** Saved Rig events with no row to attach to, and unreadable lines. */
  | { kind: "orphans"; key: string; orphans: RestoredItem[]; skipped: number }
  | {
      kind: "failure";
      key: string;
      failureKind: FailureKind;
      message: string;
      recovery: "retry" | "restart" | "none";
      detail?: string;
    };

export interface TranscriptState {
  /** The session this transcript shows; events for other sessions are ignored. */
  sessionId: string;
  items: TranscriptItem[];
  /** Item key -> position, for in-place updates of tool, permission and question rows. */
  index: Record<string, number>;
  /** A handoff drafting turn is under way: its prompt and reply stay out of the transcript. */
  hiding: boolean;
  /** Id of the replayed user message that started the hiding, so its later chunks stay hidden. */
  hidingMessageId?: string;
  /** Tool calls made in a hidden turn: their later updates stay hidden too. */
  hiddenTools: string[];
  /** The user row that opened the turn under way. */
  turnKey?: string;
  /** Prompts sent in this turn that Claude has not read yet, oldest first. */
  unread: readonly UnreadPrompt[];
  /** Item key -> when it started and ended; kept off the items so they stay plain content. */
  times: Record<string, ItemTimes>;
}

export type { ItemTimes };

export function initialTranscript(sessionId: string): TranscriptState {
  return { sessionId, items: [], index: {}, hiding: false, hiddenTools: [], unread: [], times: {} };
}

/** A message of yours that Claude has not read, so it can still be taken back. */
export function isUnread(tr: TranscriptState, key: string): boolean {
  const item = tr.items[tr.index[key] ?? -1];
  return item?.kind === "user" && (item.queued === true || tr.unread.some((p) => p.key === key));
}

const imagesOf = (event: { images?: ImageRef[] }) =>
  event.images?.length ? { images: event.images } : {};

export function reduceTranscript(state: TranscriptState, event: RigEvent): TranscriptState {
  const next = reduceItems(state, event);
  if (event.type === "session_reset" || event.type === "restored") return next;
  return stampReceipts(next === state ? next : stampTimes(state, next, event), event);
}

/** Records starts and ends for the rows this event added or finished. */
function stampTimes(
  prev: TranscriptState,
  next: TranscriptState,
  event: RigEvent,
): TranscriptState {
  let times = next.times;
  const set = (key: string, patch: Partial<ItemTimes>) => {
    const old = times[key];
    if (patch.startedAt === undefined && old === undefined) return;
    times = { ...times, [key]: { ...old, ...patch } as ItemTimes };
  };
  if (next.items.length > prev.items.length) {
    // Pushing any other row, even another thought, closes an open thought.
    const last = prev.items[prev.items.length - 1];
    const added = next.items[next.items.length - 1] as TranscriptItem;
    if (
      last?.kind === "thought" &&
      added.key !== last.key &&
      times[last.key]?.endedAt === undefined
    ) {
      set(last.key, { endedAt: event.at });
    }
    if (
      times[added.key] === undefined &&
      (added.kind === "user" ||
        added.kind === "agent" ||
        added.kind === "thought" ||
        added.kind === "tool" ||
        added.kind === "permission" ||
        added.kind === "question" ||
        added.kind === "turn_end")
    ) {
      set(added.key, { startedAt: event.at });
    }
  }
  if (event.type === "user_prompt" && event.queuedSeq !== undefined) {
    const queuedKey = `e${event.queuedSeq}`;
    if (next.index[queuedKey] !== undefined) set(queuedKey, { startedAt: event.at });
  }
  if (event.type === "tool_call" || event.type === "tool_call_update") {
    const key = `tool:${event.toolCallId}`;
    if (
      (event.status === "completed" || event.status === "failed") &&
      times[key]?.endedAt === undefined
    ) {
      set(key, { endedAt: event.at });
    }
  }
  return times === next.times ? next : { ...next, times };
}

function reduceItems(state: TranscriptState, event: RigEvent): TranscriptState {
  const sessionId = "sessionId" in event ? event.sessionId : undefined;
  // Unrecognised traffic and failures with no session (e.g. an unknown notification, a failed
  // start) still show in the main view.
  const sessionless =
    (event.type === "unrecognised" ||
      event.type === "failure" ||
      event.type === "prompt_queued" ||
      event.type === "prompt_withdrawn" ||
      event.type === "notice") &&
    sessionId === undefined;
  if (sessionId !== state.sessionId && !sessionless) {
    return state;
  }
  const key = `e${event.seq}`;

  switch (event.type) {
    case "prompt_queued":
      if (isHandoffPrompt(event.text)) return state;
      return push(state, { kind: "user", key, text: event.text, queued: true, ...imagesOf(event) });

    case "user_prompt": {
      if (isHandoffPrompt(event.text)) return startHiding(state);
      if (state.hiding) state = stopHiding(state);
      const queuedKey = event.queuedSeq === undefined ? undefined : `e${event.queuedSeq}`;
      const at = queuedKey === undefined ? undefined : state.index[queuedKey];
      const item: TranscriptItem = {
        kind: "user",
        key: queuedKey !== undefined && at !== undefined ? queuedKey : key,
        text: event.text,
        ...imagesOf(event),
        ...(state.turnKey === undefined || event.queuedSeq !== undefined ? {} : { midTurn: true }),
      };
      const next = at === undefined ? push(state, item) : replaceAt(state, at, item);
      return { ...next, turnKey: state.turnKey ?? item.key };
    }

    case "prompt_withdrawn": {
      if (state.index[event.key] === undefined) return state;
      return withItems(
        state,
        state.items.filter((item) => item.key !== event.key),
      );
    }

    case "message_chunk": {
      if (event.role === "user") {
        if (
          state.hiding &&
          event.messageId !== undefined &&
          event.messageId === state.hidingMessageId
        ) {
          return state;
        }
        if (isHandoffPrompt(event.text)) return startHiding(state, event.messageId);
        if (state.hiding) state = stopHiding(state);
      } else if (state.hiding) {
        return state;
      }
      const last = state.items[state.items.length - 1];
      const grows = last && last.kind === event.role && last.messageId === event.messageId;
      const text = grows ? last.text + event.text : event.text;
      const reaction =
        event.role === "agent" && event.parentToolUseId === undefined
          ? splitReaction(text).reaction
          : undefined;
      if (reaction) state = react(state, reaction);
      return grows
        ? replaceAt(state, state.items.length - 1, { ...last, text })
        : push(state, withOptional({ kind: event.role, key, text }, "messageId", event.messageId));
    }

    case "message_image": {
      if (state.hiding) return state;
      const last = state.items[state.items.length - 1];
      if (last && last.kind === "user" && !last.queued && last.messageId === event.messageId) {
        return replaceAt(state, state.items.length - 1, {
          ...last,
          images: [...(last.images ?? []), event.image],
        });
      }
      return push(
        state,
        withOptional(
          { kind: "user", key, text: "", images: [event.image] },
          "messageId",
          event.messageId,
        ),
      );
    }

    case "tool_call":
    case "tool_call_update": {
      const toolKey = `tool:${event.toolCallId}`;
      const at = state.index[toolKey];
      if (state.hiddenTools.includes(event.toolCallId)) return state;
      if (state.hiding && at === undefined) {
        return { ...state, hiddenTools: [...state.hiddenTools, event.toolCallId] };
      }
      const existing = at === undefined ? undefined : state.items[at];
      const base: ToolItem =
        existing?.kind === "tool"
          ? existing
          : {
              kind: "tool",
              key: toolKey,
              toolCallId: event.toolCallId,
              title: "Tool call",
              status: "pending",
              content: [],
            };
      const next = { ...base, ...toolPatch(event) };
      return at === undefined ? push(state, next) : replaceAt(state, at, next);
    }

    case "permission_request":
      return upsert(state, `permission:${event.toolCallId}`, (key) =>
        withOptional(
          withOptional(
            {
              kind: "permission",
              key,
              toolCallId: event.toolCallId,
              title: event.title,
              isPlanApproval: event.isPlanApproval,
              options: event.options,
              content: event.content,
            },
            "toolName",
            event.toolName,
          ),
          "toolKind",
          event.toolKind,
        ),
      );

    case "permission_outcome": {
      const at = state.index[`permission:${event.toolCallId}`];
      const item = at === undefined ? undefined : state.items[at];
      if (at === undefined || item?.kind !== "permission") return state;
      const option = item.options.find((o) => o.optionId === event.optionId);
      const outcome =
        event.optionId === undefined
          ? { label: "Cancelled", allowed: false }
          : {
              optionId: event.optionId,
              label: option?.name ?? event.optionId,
              allowed: option?.kind.startsWith("allow") ?? false,
            };
      return replaceAt(state, at, { ...item, outcome });
    }

    case "question":
      return upsert(state, `question:${event.toolCallId}`, (key) => ({
        kind: "question",
        key,
        toolCallId: event.toolCallId,
        message: event.message,
        questions: event.questions,
      }));

    case "question_answer": {
      const at = state.index[`question:${event.toolCallId}`];
      const item = at === undefined ? undefined : state.items[at];
      if (at === undefined || item?.kind !== "question") return state;
      return replaceAt(state, at, { ...item, answer: event.action });
    }

    case "compaction":
      return push(state, {
        kind: "compaction",
        key,
        preTokens: event.preTokens,
        postTokens: event.postTokens,
      });

    case "turn_end": {
      // A hidden (handoff draft) turn's end is hidden too, cancelled or not.
      if (state.hiding) return stopHiding(state);
      const { turnKey, ...rest } = state;
      return push(
        rest,
        withOptional({ kind: "turn_end", key, stopReason: event.stopReason }, "startKey", turnKey),
      );
    }

    case "unrecognised":
      return push(state, { kind: "unrecognised", key, source: event.source, reason: event.reason });

    case "failure": {
      // A failed turn sends no turn_end, so a hidden (draft) turn ends here.
      if (state.hiding) state = stopHiding(state);
      if (sessionId !== undefined && !event.turnGoesOn) {
        const { turnKey: _, ...rest } = state;
        state = rest;
      }
      const item: TranscriptItem = {
        kind: "failure",
        key,
        failureKind: event.kind,
        message: event.message,
        recovery: event.recovery,
      };
      return push(state, event.detail === undefined ? item : { ...item, detail: event.detail });
    }

    case "notice":
      return push(state, { kind: "notice", key, message: event.message });

    case "recap":
      return push(state, {
        kind: "recap",
        key,
        loops: event.loops,
        ...(event.recap === undefined ? {} : { recap: event.recap }),
      });

    case "restored":
      return restore(state, event, key);

    case "session_reset":
      return initialTranscript(state.sessionId);

    default:
      return state;
  }
}

/**
 * Puts a reaction on the newest prompt Claude has read, unless that one opened the turn. Replayed
 * prompts carry no receipt: there it goes on the one above.
 */
function react(state: TranscriptState, reaction: Reaction): TranscriptState {
  const at = state.items.findLastIndex((item) => {
    const times = state.times[item.key];
    return item.kind === "user" && !item.queued && (!times?.sent || times.readAt !== undefined);
  });
  const item = state.items[at];
  if (item?.kind !== "user" || item.reaction === reaction) return state;
  if (state.times[item.key]?.sent && !item.midTurn) return state;
  return replaceAt(state, at, { ...item, reaction });
}

function startHiding(state: TranscriptState, messageId?: string): TranscriptState {
  const { hidingMessageId: _, ...rest } = state;
  return {
    ...rest,
    hiding: true,
    ...(messageId === undefined ? {} : { hidingMessageId: messageId }),
  };
}

function stopHiding(state: TranscriptState): TranscriptState {
  const { hidingMessageId: _, ...rest } = state;
  return { ...rest, hiding: false };
}

type ToolItem = Extract<TranscriptItem, { kind: "tool" }>;

function toolPatch(event: Extract<RigEventBody, { type: "tool_call" | "tool_call_update" }>) {
  const patch: Partial<ToolItem> = {};
  const fields: ToolFields = event;
  if (fields.title !== undefined) patch.title = fields.title;
  if (fields.toolName !== undefined) patch.toolName = fields.toolName;
  if (fields.kind !== undefined) patch.toolKind = fields.kind;
  if (fields.status !== undefined) patch.status = fields.status;
  if (fields.content !== undefined) patch.content = fields.content;
  if (fields.rawInput !== undefined) patch.rawInput = fields.rawInput;
  if (fields.rawOutput !== undefined) patch.rawOutput = fields.rawOutput;
  return patch;
}

/** Each restored request goes right after its anchor's tool row, in saved order. */
function restore(
  state: TranscriptState,
  event: Extract<RigEvent, { type: "restored" }>,
  key: string,
): TranscriptState {
  const items = state.items.slice();
  const orphans = [...event.orphans];
  /** Anchor -> where its next restored row goes. */
  const next = new Map<string, number>();
  for (const restored of event.items) {
    const rowKey = `${restored.kind}:${restored.request.toolCallId}`;
    if (items.some((i) => i.key === rowKey)) continue;
    const anchorAt =
      restored.anchor === undefined
        ? -1
        : items.findIndex((i) => i.key === `tool:${restored.anchor}`);
    if (anchorAt === -1) {
      orphans.push(restored);
      continue;
    }
    const at = next.get(restored.anchor as string) ?? anchorAt + 1;
    items.splice(at, 0, restoredRow(restored, rowKey));
    for (const [anchor, pos] of next) if (pos >= at) next.set(anchor, pos + 1);
    next.set(restored.anchor as string, at + 1);
  }
  if (orphans.length > 0 || event.skipped > 0) {
    items.push({ kind: "orphans", key, orphans, skipped: event.skipped });
  }
  return withItems(state, items);
}

function withItems(state: TranscriptState, items: TranscriptItem[]): TranscriptState {
  const index: Record<string, number> = {};
  for (const [i, item] of items.entries()) index[item.key] = i;
  return { ...state, items, index };
}

function restoredRow(restored: RestoredItem, key: string): TranscriptItem {
  if (restored.kind === "question") {
    const r = restored.request;
    return {
      kind: "question",
      key,
      toolCallId: r.toolCallId,
      message: r.message,
      questions: r.questions,
      answer: restored.action ?? "unanswered",
    };
  }
  const r = restored.request;
  const option = r.options.find((o) => o.optionId === restored.optionId);
  const outcome = !restored.answered
    ? { label: "no answer recorded", allowed: false }
    : restored.optionId === undefined
      ? { label: "Cancelled", allowed: false }
      : {
          optionId: restored.optionId,
          label: option?.name ?? restored.optionId,
          allowed: option?.kind.startsWith("allow") ?? false,
        };
  return withOptional(
    {
      kind: "permission" as const,
      key,
      toolCallId: r.toolCallId,
      title: r.title,
      isPlanApproval: r.isPlanApproval,
      options: r.options,
      content: r.content,
      outcome,
    },
    "toolName",
    r.toolName,
  );
}

function push(state: TranscriptState, item: TranscriptItem): TranscriptState {
  return {
    ...state,
    items: [...state.items, item],
    index: { ...state.index, [item.key]: state.items.length },
  };
}

function replaceAt(state: TranscriptState, at: number, item: TranscriptItem): TranscriptState {
  const items = state.items.slice();
  items[at] = item;
  return { ...state, items };
}

function upsert(
  state: TranscriptState,
  key: string,
  make: (key: string) => TranscriptItem,
): TranscriptState {
  const at = state.index[key];
  return at === undefined ? push(state, make(key)) : replaceAt(state, at, make(key));
}

function withOptional<T extends object, K extends string, V>(
  obj: T,
  key: K,
  value: V | undefined,
): T {
  return value === undefined ? obj : { ...obj, [key]: value };
}
