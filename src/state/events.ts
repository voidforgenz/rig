/**
 * RigEvent: the one normalised event type. Everything that happens in a tab is appended to its
 * EventLog as a RigEvent; UI state comes from pure reducers over that log.
 *
 * Anchoring: agent message IDs and toolCallIds are stable across resume
 * replay, so reducers and persisted Rig events key on those. User-message IDs are not stable.
 */

import type { PlanEntry, Stage } from "./stages.ts";

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "diff"; path: string; oldText: string | null; newText: string }
  | { type: "other"; summary: string };

export interface ConfigOptionChoice {
  value: string;
  name: string;
  description?: string;
}

export interface ConfigOption {
  id: string;
  name: string;
  category?: string;
  currentValue: string;
  options: ConfigOptionChoice[];
}

export interface CommandInfo {
  name: string;
  description: string;
  hint?: string;
}

/** A past session from `session/list`, for the resume picker. */
export interface SessionSummary {
  sessionId: string;
  title?: string;
  updatedAt?: string;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
}

export interface QuestionChoice {
  value: string;
  label: string;
  description?: string;
}

export interface Question {
  /** Form field id the answer goes back under, e.g. `question_0`. */
  fieldId: string;
  header: string;
  text: string;
  multiSelect: boolean;
  choices: QuestionChoice[];
  /** Field id for the free-text "Other" answer, when offered. */
  customFieldId?: string;
}

export interface ToolFields {
  title?: string;
  toolName?: string;
  kind?: string;
  status?: ToolStatus;
  content?: ToolContent[];
  rawInput?: unknown;
  rawOutput?: unknown;
}

/** An assumption the observer spotted, citing the window ids (msg_/toolu_/child session) it read. */
export interface ObservedAssumption {
  text: string;
  cites: string[];
}

/** The observer's "hand this to a local model" call; shown only with local models. */
export interface RoutingSuggestion {
  task: string;
  reason: string;
  cites: string[];
}

export type ObserverStatus = "online" | "paused" | "retrying";

/** An image sent with a prompt. The bytes stay in the tab's attachment store, never in events. */
export interface ImageRef {
  id: string;
  name: string;
  mimeType: string;
  width: number;
  height: number;
}

/** Live rate-limit state for one window; `percent` is 0-100, `resetsAt` epoch ms. */
export type RateLimitEvent = {
  type: "rate_limit";
  sessionId: string;
  window: "five_hour" | "seven_day" | "other";
  percent?: number;
  resetsAt?: number;
  status: "allowed" | "allowed_warning" | "rejected";
};

export type RigEventBody =
  | {
      type: "session_ready";
      sessionId: string;
      modeId?: string;
      configOptions: ConfigOption[];
    }
  | {
      type: "user_prompt";
      sessionId: string;
      text: string;
      /** The `prompt_queued` event this prompt was waiting as. */
      queuedSeq?: number;
      images?: ImageRef[];
    }
  /** The user sent a prompt before the session was ready; it goes out once it is. */
  | { type: "prompt_queued"; text: string; images?: ImageRef[] }
  /**
   * A prompt taken back before Claude read it, by its row's key. No session when it was still
   * waiting for one.
   */
  | { type: "prompt_withdrawn"; sessionId?: string; key: string }
  | {
      type: "message_chunk";
      sessionId: string;
      role: "agent" | "thought" | "user";
      messageId?: string;
      text: string;
      parentToolUseId?: string;
    }
  /**
   * A replayed user image, straight from the adapter. The controller moves its bytes into the
   * tab's attachment store and logs a `message_image` instead, so this never reaches the log.
   */
  | { type: "image_chunk"; sessionId: string; messageId?: string; mimeType: string; data: string }
  /** A replayed user image, by ref. */
  | { type: "message_image"; sessionId: string; messageId?: string; image: ImageRef }
  | ({
      type: "tool_call";
      sessionId: string;
      toolCallId: string;
      parentToolUseId?: string;
    } & ToolFields)
  | ({
      type: "tool_call_update";
      sessionId: string;
      toolCallId: string;
      parentToolUseId?: string;
    } & ToolFields)
  | {
      type: "compaction";
      sessionId: string;
      toolCallId: string;
      trigger?: string;
      preTokens: number;
      postTokens: number;
      durationMs?: number;
    }
  | {
      type: "usage";
      sessionId: string;
      used: number;
      size: number;
      cost?: { amount: number; currency: string };
      model?: string;
    }
  | {
      /**
       * The session's last context reading from the run record, shown after /reload until a live
       * `usage` lands (the resume replay sends none). Display only: never stored, no activity.
       */
      type: "context_restored";
      sessionId: string;
      used: number;
      size: number;
      model?: string;
    }
  | RateLimitEvent
  /** The local profile's context size from the runner preset; null = not known yet. */
  | { type: "context_size"; sessionId: string; size: number | null }
  | { type: "commands"; sessionId: string; commands: CommandInfo[] }
  | { type: "config_options"; sessionId: string; configOptions: ConfigOption[] }
  | { type: "mode"; sessionId: string; modeId: string }
  | { type: "session_info"; sessionId: string; title?: string; updatedAt?: string }
  /** The agent's task list (TodoWrite and Task tools); each update carries the whole list. */
  | {
      type: "plan";
      sessionId: string;
      entries: PlanEntry[];
      /** Restored on resume (the adapter doesn't replay plans): when it was saved. */
      savedAt?: number;
      /** Restored on resume: the round the saved plans had reached. */
      round?: number;
    }
  | {
      type: "subagent";
      sessionId: string;
      childSessionId: string;
      title?: string;
      agentType?: string;
      state: string;
      stopReason?: string;
    }
  | {
      type: "session_message";
      sessionId: string;
      messageId: string;
      senderSessionId: string;
      recipientSessionId: string;
      text: string;
    }
  | {
      type: "permission_request";
      sessionId: string;
      toolCallId: string;
      title: string;
      toolName?: string;
      toolKind?: string;
      rawInput?: unknown;
      content: ToolContent[];
      options: PermissionOption[];
      /** ExitPlanMode arrives as a `switch_mode` permission. */
      isPlanApproval: boolean;
    }
  | {
      type: "permission_outcome";
      sessionId: string;
      toolCallId: string;
      /** Absent when the request was cancelled. */
      optionId?: string;
    }
  | {
      type: "question";
      sessionId: string;
      toolCallId: string;
      message: string;
      questions: Question[];
    }
  | {
      type: "question_answer";
      sessionId: string;
      toolCallId: string;
      action: "accept" | "decline" | "cancel";
    }
  /** Claude Code has read a prompt; `text` is the prompt as it sent it back. */
  | { type: "prompt_read"; sessionId: string; text: string }
  /** Every prompt sent is answered: Claude is idle. */
  | { type: "turn_end"; sessionId: string; stopReason: string }
  /**
   * One prompt's request is over while others are open, so the turn goes on. The adapter ends the
   * running prompt's request as soon as Claude Code reads the next one, with work still to do.
   */
  | { type: "prompt_end"; sessionId: string; stopReason: string }
  | { type: "auth_status"; kind: string; label?: string }
  | {
      /** A failure to show. `sessionId` is absent when no session exists yet. */
      type: "failure";
      sessionId?: string;
      kind: FailureKind;
      message: string;
      recovery: "retry" | "restart" | "none";
      detail?: string;
      /** Other prompts are still open, so Claude is not idle. */
      turnGoesOn?: true;
    }
  | {
      /**
       * Rig-only events saved for this session, attached after the resume replay by
       * toolCallId. Orphans had no replayed tool call; `skipped` counts unreadable lines.
       */
      type: "restored";
      sessionId: string;
      items: RestoredItem[];
      orphans: RestoredItem[];
      skipped: number;
    }
  | {
      /** One observer run's checked, sanitised output. Saved to events.jsonl. */
      type: "observer_result";
      sessionId: string;
      model: string;
      overview: string;
      assumptions: ObservedAssumption[];
      /** Child session id -> one line. */
      summaries: Record<string, string>;
      /** Absent in logs written before the recap existed. */
      recap?: string;
      /** For the developer to read. Only a fresh start's starter-prompt request sends them to
       * Claude. */
      openLoops?: string[];
      routing?: RoutingSuggestion;
      /** Restored on resume: when the last saved run was made. */
      savedAt?: number;
    }
  | { type: "observer_status"; model: string; status: ObserverStatus }
  /** A message from Rig itself, e.g. a config.toml warning. */
  | { type: "notice"; sessionId?: string; message: string }
  | {
      /** The recap block shown after a restore or a long absence. Display only; never stored. */
      type: "recap";
      sessionId: string;
      recap?: string;
      loops: string[];
    }
  | {
      /**
       * The fresh-start offer after a finished task list. Display only: never stored, never
       * sent to Claude.
       */
      type: "fresh_start";
      sessionId: string;
      phase: "offered" | "drafted" | "closed";
      draft?: string;
    }
  | {
      /**
       * Stages the tab's earlier sessions finished, kept lit on the todo strip after /clear, handoff
       * or a restore. Display only: never stored.
       */
      type: "stages_carried";
      sessionId: string;
      stages: Stage[];
    }
  | {
      /** Restart + resume: reducers drop the session's state before the adapter replays it. */
      type: "session_reset";
      sessionId: string;
      reason: "restart";
    }
  | {
      type: "unrecognised";
      sessionId?: string;
      /** Where the shape came from, e.g. `session/update:plan`. */
      source: string;
      reason: string;
      raw: unknown;
    };

type Stored<T extends string> = Extract<RigEventBody, { type: T }> & { at: number };

/** A Rig-only event as saved in events.jsonl. */
export type StoredRecord = Stored<
  | "permission_request"
  | "permission_outcome"
  | "question"
  | "question_answer"
  | "observer_result"
  | "plan"
>;

/** A saved request with its latest answer; `anchor` is the main-transcript tool call it sits after. */
export type RestoredItem =
  | {
      kind: "permission";
      anchor?: string;
      request: Stored<"permission_request">;
      answered: boolean;
      /** Absent when answered by a cancel. */
      optionId?: string;
    }
  | {
      kind: "question";
      anchor?: string;
      request: Stored<"question">;
      action?: "accept" | "decline" | "cancel";
    };

export type FailureKind =
  | "start_failed"
  | "login_required"
  | "turn_failed"
  | "adapter_stopped"
  | "resume_failed"
  | "local_no_progress";

export type RigEventType = RigEventBody["type"];

/** A body once appended to a log: `seq` is unique and increasing within the log. */
export type RigEvent = RigEventBody & { seq: number; at: number };

export type EventOf<T extends RigEventType> = Extract<RigEvent, { type: T }>;
