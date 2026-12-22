/** A session controller's surface: what a tab can ask of it, and what it is made with. */
import type { Launch } from "../acp/client.ts";
import type { Attachment } from "../attach/load.ts";
import type { AttachmentStore } from "../attach/store.ts";
import type { EventLog } from "../state/event-log.ts";
import type { RigEventBody, SessionSummary } from "../state/events.ts";
import type { QuestionAnswer } from "../state/question-form.ts";

/** A prompt as the user wrote it. */
export interface Outgoing {
  text: string;
  images: Attachment[];
}

export type ControllerStatus =
  "idle" | "starting" | "ready" | "running" | "failed" | "stopped" | "shut_down";

export interface StartOptions {
  resumeSessionId?: string;
  /** The `model` value to switch to once started: the tab's saved or picked model. */
  model?: string;
}

export interface SessionController {
  readonly status: ControllerStatus;
  readonly sessionId: string | undefined;
  /** The session's live `model` config value, as the adapter last reported it. */
  readonly model: string | undefined;
  /** The session has history to reload. One that never had a prompt can't be loaded. */
  readonly resumable: boolean;
  start(options?: StartOptions): Promise<void>;
  /** Recovery for every failure row: start a new adapter, resuming the session if there is one. */
  relaunch(): Promise<void>;
  /** A local turn stopped making progress: fail it and stop the adapter; relaunch resends it. */
  abortHungTurn(message: string): Promise<void>;
  /** Images go out before the text, as ACP image blocks; `text` may be empty when there are images. */
  prompt(text: string, images?: Attachment[]): Promise<void>;
  /**
   * Takes back a prompt Claude has not read, by its row's key, and drops it from the chat.
   * Undefined when it is too late.
   */
  takeBack(key: string): Promise<Outgoing | undefined>;
  /**
   * Has Claude read these unread prompts and `extra` right away, as one message. What could not be
   * sent comes back.
   */
  sendNow(keys: readonly string[], extra: Outgoing): Promise<Outgoing | undefined>;
  /** The bytes of every image sent or replayed in this tab, by id. */
  readonly attachments: AttachmentStore;
  cancel(): Promise<void>;
  respondPermission(toolCallId: string, optionId: string): void;
  answerQuestion(toolCallId: string, answer: QuestionAnswer): void;
  setConfigOption(configId: string, value: string): Promise<void>;
  /** Past sessions for this project (resume picker). */
  listSessions(): Promise<SessionSummary[]>;
  shutdown(): Promise<void>;
}

export interface ControllerOptions {
  log: EventLog;
  launch: Launch;
  cwd: string;
  /** After a resume replay: the saved Rig events to attach, if any. */
  restore?: (sessionId: string) => RigEventBody[];
  /**
   * Checked before each adapter start; a message means don't start, and shows as a retry row. It
   * may wait (a local tab's model download); `signal` fires when the session is shut down, and a
   * start that was shut down while waiting launches nothing.
   */
  preflight?: (signal: AbortSignal) => string | undefined | Promise<string | undefined>;
  /**
   * False for a backend reached with a placeholder token: the adapter still reports "Not logged
   * in" for its config dir, though everything works (test/fixtures/local-profile.jsonl). Default true.
   */
  needsClaudeLogin?: boolean;
  /** How long shutdown waits for a cancelled turn before cutting the adapter off. */
  cancelTimeoutMs?: number;
  /** More system-prompt text after the assumption instruction, read at every start. */
  systemAppend?: () => string;
  /** Folders loaded as local Claude Code plugins at every start (Rig's bundled skills); none when absent. */
  pluginDirs?: () => readonly string[];
  /**
   * The `model` config value a session is switched to (config.toml's `claude.model`) when the
   * adapter offers it, no model was asked for, and the session starts on another. A resume needs
   * it too: the adapter re-applies `model` from Claude's settings.json over the session's own.
   */
  defaultModel?: string;
  /** Something worth a log line that leaves the session usable. */
  onWarn?: (message: string) => void;
  /**
   * A side session no one watches (the probes): every permission request and question is logged
   * and answered cancelled at once, never left waiting and never answered on the user's behalf.
   */
  cancelAsks?: boolean;
}
