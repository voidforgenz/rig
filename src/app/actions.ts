/** What the interface can ask for (`ui/actions.ts`), carried out on the tabs and on disk. */
import { clipboardImage } from "../attach/clipboard.ts";
import { loadImagePath, realLoadDeps } from "../attach/load.ts";
import type { ProjectConfig, RigConfig } from "../persist/config.ts";
import { readRigLogAsync } from "../persist/rig-log.ts";
import { type RunSummary, summarizeRuns } from "../persist/run-summaries.ts";
import { listRuns, type RunRecord, readRuns } from "../persist/runs.ts";
import { trustProject } from "../persist/trust.ts";
import { readClipboardPng } from "../platform/image-tools.ts";
import { LOCAL_MODELS_NOTE } from "../platform/local-models.ts";
import { pidAlive } from "../platform/pid.ts";
import type { Runner } from "../runner/runner.ts";
import type { RigActions } from "../ui/actions.ts";
import { openLink } from "../ui/transcript/links.ts";
import { listLocalModels } from "./local-profile.ts";
import type { ProjectFiles } from "./project-files.ts";
import { latestTab } from "./tabs/run-record.ts";
import type { TabManager } from "./tabs/types.ts";

export function createActions(opts: {
  tabs: TabManager;
  config: RigConfig;
  home: string;
  cwd: string;
  files: Pick<ProjectFiles, "saveNotes">;
  /** None where local models aren't available. */
  runner: Runner | undefined;
  projectRoot: string;
  projectConfig: ProjectConfig | undefined;
  pressCtrlC(): "armed" | "exiting";
  quit(): void;
  /** None without the `rig` launcher, which does the restarting. */
  reload: (() => void) | undefined;
  log(level: "warn" | "error", message: string): void;
}): { actions: RigActions; reportError(error: unknown): void } {
  const { tabs, config, home, files, runner, projectRoot, projectConfig } = opts;
  const activeId = () => tabs.model.active()?.id ?? "";
  const notice = (message: string) =>
    void tabs.log(activeId())?.append({ type: "notice", message });
  const reportError = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    opts.log("error", message);
    tabs
      .log(activeId())
      ?.append({ type: "failure", kind: "turn_failed", message, recovery: "none" });
  };
  const active = () => tabs.controller(activeId());
  /** Controller calls throw when the session is not live (starting, failed). */
  const guard = (run: () => unknown) => {
    try {
      void Promise.resolve(run()).catch(reportError);
    } catch (error) {
      reportError(error);
    }
  };
  /** The runs the picker last listed, so a restore finds its record without re-reading disk. */
  let listedRuns: RunRecord[] = [];
  /** Only into the restored session itself: never a fallback session or another tab. */
  const offerFreshStartIn = (id: string | undefined, sessionId: string) => {
    const controller = id === undefined ? undefined : tabs.controller(id);
    if (id !== undefined && controller?.sessionId === sessionId && controller.status === "ready") {
      tabs.offerFreshStart(id);
    } else {
      tabs.log(id ?? activeId())?.append({
        type: "notice",
        message: "That tab didn't come back, so there's no fresh start.",
      });
    }
  };
  const loadDeps = realLoadDeps();
  const actions: RigActions = {
    // A draft still being written is cancelled first; a written one is closed.
    prompt: (text, images) => {
      const tabId = activeId();
      guard(async () => {
        await tabs.cancelDraft(tabId);
        await tabs.controller(tabId)?.prompt(text, images);
      });
    },
    takeBack: async (key) => {
      try {
        return await active()?.takeBack(key);
      } catch (error) {
        opts.log("warn", `take back: ${error instanceof Error ? error.message : error}`);
        return undefined;
      }
    },
    sendNow: async (keys, extra) => {
      const tabId = activeId();
      await tabs.cancelDraft(tabId);
      return tabs.controller(tabId)?.sendNow(keys, extra);
    },
    attachPaths: (paths) => Promise.all(paths.map((path) => loadImagePath(path, loadDeps))),
    attachClipboard: () => clipboardImage(() => readClipboardPng(), loadDeps),
    notice,
    imageOf: (id) => active()?.attachments.get(id),
    cancel: () => guard(() => active()?.cancel()),
    respondPermission: (id, optionId) => guard(() => active()?.respondPermission(id, optionId)),
    answerQuestion: (id, answer) => guard(() => active()?.answerQuestion(id, answer)),
    relaunch: () => guard(() => active()?.relaunch()),
    setConfigOption: (configId, value) => guard(() => active()?.setConfigOption(configId, value)),
    newTab: () => guard(() => tabs.open()),
    resume: (sessionId) => guard(() => tabs.resume(sessionId)),
    listSessions: async () => (await active()?.listSessions()) ?? [],
    listRuns: async (limit): Promise<RunSummary[]> => {
      listedRuns = listRuns(readRuns(home), {
        cwd: opts.cwd,
        currentRunId: tabs.runId() ?? "",
        alive: pidAlive,
        ...(limit === undefined ? {} : { limit }),
      });
      // Session titles are only a fallback for runs with no recap.
      const titles = new Map<string, string>();
      try {
        for (const s of (await active()?.listSessions()) ?? []) {
          if (s.title) titles.set(s.sessionId, s.title);
        }
      } catch {
        // no titles
      }
      // Read every listed session's log up front, off the event loop, so the picker never blocks.
      const ids = [
        ...new Set(listedRuns.flatMap((r) => r.tabs.flatMap((t) => [t.sessionId, ...t.earlier]))),
      ];
      const logs = new Map(
        await Promise.all(ids.map(async (sid) => [sid, await readRigLogAsync(home, sid)] as const)),
      );
      return summarizeRuns(
        listedRuns,
        (sid) => logs.get(sid) ?? { records: [], skipped: 0 },
        titles,
      );
    },
    restoreRun: (runId) => {
      const run = listedRuns.find((r) => r.id === runId);
      if (run) guard(() => tabs.restoreRun(run));
    },
    restoreTab: (runId, index) => {
      const tab = listedRuns.find((r) => r.id === runId)?.tabs[index];
      if (tab) guard(() => tabs.restoreTab(tab));
    },
    // Restores, then offers a fresh start in the run's most recently active tab, or the chosen one.
    freshStartFrom: (runId, index) => {
      const run = listedRuns.find((r) => r.id === runId);
      const tab = index === undefined ? (run ? latestTab(run) : undefined) : run?.tabs[index];
      if (!run || !tab) return;
      guard(async () => {
        const id = index === undefined ? await tabs.restoreRun(run) : await tabs.restoreTab(tab);
        offerFreshStartIn(id, tab.sessionId);
      });
    },
    freshStartFromSession: (sessionId) =>
      guard(async () => offerFreshStartIn(await tabs.resume(sessionId), sessionId)),
    closeFreshStart: () => tabs.closeFreshStart(activeId()),
    showRecap: (tabId, lastInputAt, now) =>
      void tabs.showRecap(tabId, {
        now,
        lastInputAt,
        idleMs: config.recap.idleMinutes * 60_000,
      }),
    closeTab: () => guard(() => tabs.close(activeId())),
    clear: () => guard(() => tabs.clear(activeId())),
    handoffDraft: () => tabs.handoffDraft(activeId()),
    continueWith: (draft) => guard(() => tabs.continueWith(activeId(), draft)),
    localModels: async () =>
      runner
        ? listLocalModels(runner, config.local.models)
        : { models: [], preferred: "", unavailable: LOCAL_MODELS_NOTE },
    openLocal: (model) => guard(() => tabs.open({ local: { model } })),
    switchLocalModel: (model) => guard(() => tabs.switchLocalModel(activeId(), model)),
    pressCtrlC: opts.pressCtrlC,
    quit: opts.quit,
    openUrl: (url) =>
      openLink(url, undefined, (error) => opts.log("warn", `open ${url} failed: ${error}`)),
    saveNotes: (text) => {
      try {
        files.saveNotes(text);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        opts.log("error", `notes: ${message}`);
        notice(`Couldn't save notes: ${message}`);
      }
    },
    reload: () =>
      opts.reload
        ? opts.reload()
        : notice("Reload needs the rig launcher: quit and run rig again."),
    // The text boot read and the window showed: never a fresh read of the file.
    trustProjectConfig: () => {
      if (!projectConfig || projectConfig.trusted) return false;
      try {
        trustProject(home, projectRoot, projectConfig.text);
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        opts.log("error", `trust: ${message}`);
        notice(`Couldn't trust .rig/config.toml: ${message}`);
        return false;
      }
    },
  };
  return { actions, reportError };
}
