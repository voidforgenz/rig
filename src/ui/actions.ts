/** What the interface can ask of Rig. `app/` implements these; tests pass fakes. */
import type { Attachment, Loaded } from "../attach/load.ts";
import type { HousekeepingState } from "../persist/housekeeping.ts";
import type { RunSummary } from "../persist/run-summaries.ts";
import type { SessionSummary } from "../state/events.ts";
import type { QuestionAnswer } from "../state/question-form.ts";
import type { UpdateStatus } from "../update/updater.ts";

/** One configured local model in the picker. */
export interface LocalModelRow {
  /** The model id (`owner/repo:quant`). */
  name: string;
  /** The short name shown; the id by default. */
  label?: string;
  /** Bytes; absent while unknown, and then nothing is shown. */
  size?: number;
  /** Absent until the model store has answered. */
  downloaded?: boolean;
}

/** The local model picker's list. */
export interface LocalModels {
  /** The configured `local.models`, shown at once. */
  models: LocalModelRow[];
  /** `local.models[0]`, preselected for a new tab. */
  preferred: string;
  /** One per row, each resolving with that row's downloaded state and size when known. */
  details?: Promise<LocalModelRow>[];
  /** Why there are no local models here at all: the picker's one line. */
  unavailable?: string;
}

/** A message being written: what the input and its image strip hold. */
export interface Draft {
  text: string;
  images: Attachment[];
}

/** The active tab's session. */
export interface SessionActions {
  /** `text` may be empty when images are attached. */
  prompt(text: string, images: Attachment[]): void;
  /** Takes back a prompt Claude has not read, by its row's key. Undefined when it is too late. */
  takeBack(key: string): Promise<Draft | undefined>;
  /** Has Claude read these unread prompts and `extra` at once. What could not be sent comes back. */
  sendNow(keys: readonly string[], extra: Draft): Promise<Draft | undefined>;
  /** Reads dropped image files at once (they may be temp files about to vanish). */
  attachPaths(paths: string[]): Promise<Loaded[]>;
  /** The image on the clipboard, or undefined when there is none. */
  attachClipboard(): Promise<Loaded | undefined>;
  /** A notice row in the active tab. */
  notice(message: string): void;
  /** A sent or replayed image's bytes in the active tab. */
  imageOf(id: string): Attachment | undefined;
  cancel(): void;
  respondPermission(toolCallId: string, optionId: string): void;
  answerQuestion(toolCallId: string, answer: QuestionAnswer): void;
  relaunch(): void;
  setConfigOption(configId: string, value: string): void;
}

/** Tabs, and the sessions behind them. */
export interface TabActions {
  newTab(): void;
  resume(sessionId: string): void;
  listSessions(): Promise<SessionSummary[]>;
  closeTab(): void;
  /** /clear: fresh session in this tab. */
  clear(): void;
  handoffDraft(): Promise<string>;
  continueWith(draft: string): void;
  localModels(): Promise<LocalModels>;
  /** A new local-profile tab on this model. */
  openLocal(model: string): void;
  /** Restarts the active local tab on this model and resumes its session. */
  switchLocalModel(model: string): void;
}

/** Earlier runs, recaps and fresh starts. */
export interface RunActions {
  /** Earlier runs in this project, newest first (/resume). */
  listRuns(limit?: number): Promise<RunSummary[]>;
  /** Brings back every tab of a run. */
  restoreRun(runId: string): void;
  /** Brings back one tab of a run (by its index in the run record). */
  restoreTab(runId: string, index: number): void;
  /** Restores a run (or one of its tabs), then offers a fresh start from it. */
  freshStartFrom(runId: string, index?: number): void;
  /** Resumes one session (a tab's earlier one), then offers a fresh start from it. */
  freshStartFromSession(sessionId: string): void;
  /** n or Esc on the fresh-start window: closes the active tab's offer. */
  closeFreshStart(): void;
  /** Adds the recap block to that tab if the user has been away since `lastInputAt`. */
  showRecap(tabId: string, lastInputAt: number | undefined, now: number): void;
}

/** Rig itself. */
export interface ProcessActions {
  /** Ctrl+C: "armed" on the first press, "exiting" on the second within 2 s. */
  pressCtrlC(): "armed" | "exiting";
  quit(): void;
  /** Restarts Rig in place and restores this run's tabs. */
  reload(): void;
  /**
   * Trusts the project's `.rig/config.toml` for exactly the text boot read and the window showed.
   * False when nothing was written, so there is nothing to reload for.
   */
  trustProjectConfig(): boolean;
  /** Writes the project notes from the /notes window. */
  saveNotes(text: string): void;
  /** Opens a link clicked in Claude's text (http and https only). */
  openUrl(url: string): void;
}

export interface RigActions extends SessionActions, TabActions, RunActions, ProcessActions {}

/** /housekeeping: memories proposed from finished sessions. */
export interface Housekeeping {
  state(): HousekeepingState;
  /** Reads what another Rig window changed. */
  refresh(): void;
  turnOn(): void;
  turnOff(): void;
  pause(paused: boolean): void;
  /** These throw, with the reason as the message, when they can't. */
  accept(id: string): void;
  reject(id: string): void;
  undo(): void;
}

/** /update: a newer Rig to install. */
export interface Updates {
  status(): UpdateStatus;
  /** Checks now, and downloads a newer version. */
  update(): void;
  /** How many other Rigs are open; an update waits for them. */
  others(): number;
}

/** Rig's one-time offer to install the missing plugins; each answer is final for this run. */
export interface PluginOffer {
  names: string[];
  install(): void;
  /** Remembered: Rig never asks again. */
  decline(): void;
}
