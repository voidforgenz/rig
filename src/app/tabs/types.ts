/** What the tab manager takes and offers, and the session behind each tab. */
import type { Launch } from "../../acp/client.ts";
import type { NoProgressLimits } from "../../detectors/no-progress.ts";
import type { Observer, ObserverOptions } from "../../observer/observer.ts";
import type { RigLogWriter } from "../../persist/rig-log.ts";
import type { RunRecord, RunTab } from "../../persist/runs.ts";
import type { Timers } from "../../platform/timers.ts";
import type { ContextProbe } from "../../session/context-probe.ts";
import type { SessionController, StartOptions } from "../../session/controller.ts";
import type { UsageProbe } from "../../session/usage-probe.ts";
import type { ContextBreakdown } from "../../state/context.ts";
import type { EventLog } from "../../state/event-log.ts";
import type { RigEvent } from "../../state/events.ts";
import type { FinishState } from "../../state/fresh-start.ts";
import type { Limits } from "../../state/usage.ts";
import type { Schedule } from "../../ui/session-view.ts";
import type { TabsModel } from "../../ui/tabs-model.ts";

/** What local-profile tabs need. */
export interface LocalProfileOptions {
  /** The adapter launcher for a model. */
  launch(model: string): Launch;
  /**
   * Why this model's tab can't start right now, if so; waits for the model's file and the server
   * (a download can take a long while). `report` shows progress in the tab ("downloading ... 34%",
   * undefined clears it); `signal` fires when the tab closes or switches model.
   */
  preflight(
    model: string,
    report: (text: string | undefined) => void,
    signal: AbortSignal,
  ): string | undefined | Promise<string | undefined>;
  /** The configured `local.models` ids, in order: the first is where an unknown model lands. */
  models: readonly string[];
  limits: NoProgressLimits;
  timers?: Timers;
}

export interface TabManagerOptions {
  launch: Launch;
  cwd: string;
  /** The last tab closed. */
  onEmpty(): void;
  onWaitingStart(tabId: string): void;
  schedule?: Schedule;
  /** Rig-only events on disk under `root`; off when absent. */
  persist?: { root: string; onError?: (message: string) => void };
  /** One local observer per tab session; off when absent. */
  observer?: Omit<ObserverOptions, "log" | "paused">;
  /** Local-profile tabs; unavailable when absent. */
  local?: LocalProfileOptions;
  /** Records which sessions this run holds, for /resume; off when absent. */
  runs?: { id: string; sync(tabs: RunTab[]): void };
  /** Every session on screen, from the moment it opens; heard again on each change. */
  onSessions?(open: { sessionId: string; local: boolean; handedOff?: boolean }[]): void;
  /** Clock for `lastActiveAt`. */
  now?: () => number;
  /** Every batch from every tab's log (the git line refreshes on turn ends and tool results). */
  onEvents?(batch: readonly RigEvent[]): void;
  /** The project whose `.rig/open-loops.md` Claude tabs keep at each turn end; off when absent. */
  projectRoot?: string;
  /** Extra system-prompt text for every session start: the project notes. */
  systemAppend?: () => string;
  /** Local Claude Code plugin folders for Claude tabs (Rig's bundled skills); local tabs get none. */
  pluginDirs?: () => readonly string[];
  /** The model new Claude tabs start on (config.toml's `claude.model`); local tabs ignore it. */
  claudeModel?: string;
  /** A warning that leaves the tab usable, for the debug log. */
  onWarn?: (message: string) => void;
  /** The side session that answers `/usage` for the account; no limits without it. */
  usage?: Pick<UsageProbe, "check">;
  /** The `/context` probe on the side adapter: Claude tabs' breakdowns; none without it. */
  context?: Pick<ContextProbe, "measure">;
  /** The deferred context measures' timers (tests replace them). */
  contextTimers?: Timers;
}

export interface OpenOptions extends StartOptions {
  /** Rig notices (config warnings) shown at the top of the new tab. */
  notices?: string[];
  /** Opens a local-profile tab on this model id. */
  local?: { model: string };
}

/** When the tab was last used, and how long away counts as returning. */
export interface IdleCheck {
  now: number;
  lastInputAt: number | undefined;
  idleMs: number;
}

export interface TabManager {
  model: TabsModel;
  /** Opens a tab and starts its session; resolves once it is ready (or failed). */
  open(options?: OpenOptions): Promise<string>;
  /**
   * Switches to the tab showing that session, or opens it in a new tab. Sessions listed from a
   * local tab live in the local config dir, so they reopen on the local profile.
   */
  resume(sessionId: string): Promise<string>;
  close(tabId: string): Promise<void>;
  /** /clear: a fresh session in the same tab; the old one stays resumable. */
  clear(tabId: string): Promise<void>;
  /** Asks the tab's session for a starter prompt and returns its reply. */
  handoffDraft(tabId: string): Promise<string>;
  /** Handoff confirmed: a fresh session in this tab, seeded with the draft. */
  continueWith(tabId: string, draft: string): Promise<void>;
  /** Restarts a local tab's adapter on another model and resumes its session. */
  switchLocalModel(tabId: string, model: string): Promise<void>;
  controller(tabId: string): SessionController | undefined;
  log(tabId: string): EventLog | undefined;
  controllers(): SessionController[];
  /**
   * Brings a recorded run back: tabs in record order, the most recently active selected. Returns
   * that tab's id, if it is open.
   */
  restoreRun(run: RunRecord): Promise<string | undefined>;
  /** Brings one recorded tab back and returns its tab id. */
  restoreTab(tab: RunTab): Promise<string>;
  /**
   * Appends the recap block (summary and open loops) to the tab's log. `force` skips the idle
   * check; an `IdleCheck` applies it. Never repeats a block unchanged. True if appended.
   */
  showRecap(tabId: string, force?: boolean | IdleCheck): boolean;
  /**
   * Offers a fresh start: appends `offered`, then asks the session for a starter
   * prompt with the tab's open loops and appends `drafted`. Does nothing while one is open.
   */
  offerFreshStart(tabId: string): void;
  /** The user typed a prompt: cancels a draft turn still running (and waits), then closes. */
  cancelDraft(tabId: string): Promise<void>;
  /** n or Esc: closes the offer, cancelling a draft turn still running. */
  closeFreshStart(tabId: string): void;
  runId(): string | undefined;
  /** The account's plan limits (reactive): the last `/usage` answer, live updates from any tab on top. */
  limits(): Limits | undefined;
  /**
   * Asks the side session for `/usage`, unless it was asked under a minute ago, its last answer had
   * no limits (an API-key account: not again this run), or no Claude tab is open.
   */
  refreshLimits(): void;
  /** The tab's last `/context` breakdown (reactive); none on local tabs, or until one lands. */
  breakdown(tabId: string): ContextBreakdown | undefined;
  /** Writes every tab's pending Rig events (the quit path). */
  flush(): Promise<void>;
}

export interface TabSession {
  log: EventLog;
  controller: SessionController;
  writer?: RigLogWriter;
  observer?: Observer;
  localModel?: string;
  /** Local-profile helpers to stop with the session. */
  localWatchers: Array<{ dispose(): void }>;
  /** Watches the session's own turns for a finished task list. */
  finish: { state: FinishState; stop(): void };
}

/** The session behind each open tab, by tab id. A tab keeps its id when its session is replaced. */
export type Sessions = Map<string, TabSession>;

/** The tab holding this log's session, if it hasn't been replaced or closed. */
export function tabOfLog(sessions: Sessions, log: EventLog): string | undefined {
  for (const [tabId, s] of sessions) if (s.log === log) return tabId;
  return undefined;
}
