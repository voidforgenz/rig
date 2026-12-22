/**
 * Starts Rig: debug log + console routing, the renderer, one session (one adapter),
 * its view, the shutdown path and the UI. `launch` is injected so the e2e harness can run
 * the same boot against the fake agent; `main.ts` passes the real adapter.
 */

import { type FSWatcher, watch, writeFileSync } from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import { basename, join } from "node:path";
import { CliRenderEvents, type CliRenderer, createCliRenderer } from "@opentui/core";
import { render } from "@opentui/solid";
import { createSignal } from "solid-js";
import type { Launch } from "../acp/client.ts";
import { BUNDLE_FILES, BUNDLE_SOURCE_DIR } from "../bundle/files.ts";
import { claudeConfigDir, ownCopyNotices } from "../bundle/own-copy.ts";
import { claudeRunner } from "../bundle/plugin-offer.ts";
import { ensureBundle } from "../bundle/unpack.ts";
import { readIdentity } from "../git/identity.ts";
import {
  createGitWatch,
  type GitStatus,
  gitRoot,
  gitRunner,
  mainWorktree,
  readBranch,
  readGitStatus,
} from "../git/status.ts";
import { type Ask, askClaude } from "../housekeeping/model.ts";
import { loadLayeredConfig } from "../persist/config.ts";
import { housekeepingStore } from "../persist/housekeeping.ts";
import { layoutPath, readLayout, writeLayout } from "../persist/layout.ts";
import type { createNotesWatch } from "../persist/notes.ts";
import { readRedact, redactPath, writeRedact } from "../persist/redact.ts";
import { createRunRecorder, readRuns } from "../persist/runs.ts";
import { scorePath } from "../persist/score.ts";
import {
  BUILT_COMMIT,
  type BuildInfo,
  readClaudeVersion,
  readCommit,
} from "../platform/build-info.ts";
import { localModelsAvailable, OBSERVER_NOTE } from "../platform/local-models.ts";
import type { ClaudeRun } from "../platform/run.ts";
import type { RedactState } from "../privacy/redact.ts";
import { createRunner, type Runner, type RunnerState } from "../runner/runner.ts";
import { errorMessage } from "../session/controller.ts";
import { sideEnv } from "../session/profile.ts";
import { createShutdown, type Shutdown } from "../session/shutdown.ts";
import type { RigEvent, RigEventBody } from "../state/events.ts";
import { isHandoffPrompt } from "../state/handoff.ts";
import { buildDictionary } from "../state/redact-dictionary.ts";
import { App } from "../ui/app.tsx";
import { createDebugLog, type DebugLog, routeConsole } from "../ui/debug-log.ts";
import { createTheme, detectTerminal } from "../ui/theme/theme.ts";
import { registerGrammars } from "../ui/transcript/grammars.ts";
import type { UpdateMode } from "../update/mode.ts";
import type { Updater, UpdateStatus } from "../update/updater.ts";
import { createActions } from "./actions.ts";
import { startHousekeeping } from "./housekeeping.ts";
import { localProfile } from "./local-profile.ts";
import { offerMissingPlugins } from "./plugin-offer.ts";
import { createProbes } from "./probes.ts";
import { openProjectFiles } from "./project-files.ts";
import { RELOAD_EXIT } from "./supervisor.ts";
import { createTabManager } from "./tabs/manager.ts";
import type { TabManager } from "./tabs/types.ts";

export interface BootOptions {
  launch: Launch;
  /** The adapter launcher for a local-profile tab; local tabs are unavailable without it. */
  launchLocal?: (model: string, runner: Runner) => Launch;
  cwd: string;
  env: Record<string, string | undefined>;
  resumeSessionId?: string;
  /** Tests pass a test renderer; otherwise a real one is created on stdout. */
  renderer?: CliRenderer;
  exit?: (code: number) => void;
  /** Signal and crash handlers; off in unit tests. */
  installSignals?: boolean;
  /** The model server the observer and local tabs talk to; tests pass a fake. */
  runner?: Runner;
  /** A run to bring back instead of opening a fresh tab: the one before a /reload. */
  restoreRunId?: string;
  /** Set by the `rig` supervisor; /reload writes the run id here. No reload without it. */
  reloadFile?: string;
  /** Rig's own source; a change there shows "Rig updated" in the input hint. */
  sourceDir?: string;
  /** The notes watcher; tests wrap it to see it stop on quit. */
  watchNotes?: typeof createNotesWatch;
  /** The Claude profile's launcher for an adapter in `cwd`: the `/usage` side session. No limits without it. */
  launchUsage?: (cwd: string) => Launch;
  /** Only a Mac has the runner, observer and local tabs (platform/local-models.ts). */
  platform?: NodeJS.Platform;
  /**
   * Runs `claude` for the missing-plugins offer; tests pass a fake. By default the
   * CLAUDE_CODE_EXECUTABLE main.ts found, with Rig's env; no offer without one.
   */
  claudeRun?: ClaudeRun;
  /** Looks for newer versions of a built Rig; none from source. */
  updater?: (o: {
    mode: UpdateMode;
    onChange(status: UpdateStatus): void;
    log(message: string): void;
  }) => Updater;
  /** What an update did just before this start. */
  updateNotice?: string | undefined;
  /** The first frame is on screen, so a version on trial has started. */
  onScreen?: () => void;
  /** What `/housekeeping` asks; by default that same executable, and nothing without one. */
  askHousekeeping?: Ask;
}

/** Rig's own files: `~/.rig`, or RIG_HOME (tests use a temp dir). */
export function rigHome(env: Record<string, string | undefined>): string {
  return env.RIG_HOME || join(homedir(), ".rig");
}

/** The bundled plugin's folder as Claude tabs' plugin dirs; an unpack failure is a notice and none. */
export function bundledPlugins(unpack: () => string): { dirs: string[]; notice?: string } {
  try {
    return { dirs: [unpack()] };
  } catch (error) {
    return { dirs: [], notice: `Couldn't unpack Rig's bundled skills: ${errorMessage(error)}.` };
  }
}

export interface Rig {
  tabs: TabManager;
  debug: DebugLog;
  shutdown: Shutdown;
}

const THEME_MODE_WAIT_MS = 300;
/** Catches edits and commits made outside Rig. */
const GIT_POLL_MS = 10_000;

export async function boot(opts: BootOptions): Promise<Rig> {
  const debug = createDebugLog({ filePath: debugLogPath(opts.env) });
  const restoreConsole = routeConsole(debug);
  const home = rigHome(opts.env);
  // The project root comes first: its own config (trusted only) decides everything below.
  const gitRun = gitRunner(opts.cwd);
  const [root, identity, branch] = await Promise.all([
    gitRoot(gitRun),
    readIdentity(gitRun),
    readBranch(gitRun),
  ]);
  const projectRoot = root ?? opts.cwd;
  const { config, warnings, project: projectConfig } = loadLayeredConfig(home, projectRoot);
  for (const warning of warnings) debug.write("warn", warning);
  // Once per Rig process, not per tab.
  const bundle = bundledPlugins(() =>
    ensureBundle({ home, files: BUNDLE_FILES, sourceDir: BUNDLE_SOURCE_DIR }),
  );
  if (bundle.notice) debug.write("warn", bundle.notice);
  // Claude profile only; with no bundle folder there is nothing to compare.
  const ownCopies = bundle.dirs[0]
    ? ownCopyNotices({
        configDir: claudeConfigDir(opts.env),
        bundleDir: bundle.dirs[0],
        ...(opts.platform ? { platform: opts.platform } : {}),
      })
    : [];
  const startupNotices = [
    ...(opts.updateNotice ? [opts.updateNotice] : []),
    ...warnings,
    ...(bundle.notice ? [bundle.notice] : []),
    ...ownCopies,
  ];
  if (projectConfig && !projectConfig.trusted) {
    debug.write("warn", `${projectConfig.path} is not trusted; ignored`);
  }
  // Not even created where local models aren't available: creating one starts its downloads.
  const runner = localModelsAvailable(opts.platform)
    ? (opts.runner ??
      createRunner({ home, observer: config.observer.model, locals: config.local.models }))
    : undefined;
  const [runnerState, setRunnerState] = createSignal<RunnerState | undefined>(runner?.state());
  const stopRunnerWatch = runner?.subscribe(setRunnerState) ?? (() => {});
  // /reload keeps the server (and the model in memory) for the restarted Rig; quitting stops it.
  let reloading = false;

  registerGrammars();
  const renderer =
    opts.renderer ??
    (await createCliRenderer({
      exitOnCtrlC: false,
      exitSignals: [],
      consoleMode: "disabled",
      openConsoleOnError: false,
      targetFps: 30,
    }));
  const mode =
    config.theme.mode === "auto"
      ? ((await renderer.waitForThemeMode(THEME_MODE_WAIT_MS)) ?? "dark")
      : config.theme.mode;
  const terminal = detectTerminal(opts.env, config.theme.color);
  debug.write(
    "info",
    `theme ${mode}, colour ${terminal.depth}, multiplexer ${terminal.multiplexer}`,
  );
  const theme = createTheme(mode, terminal.depth);

  let uninstall = () => {};
  let quit: () => void = () => {};
  const [git, setGit] = createSignal<GitStatus>();
  const gitWatch = createGitWatch({
    read: () => readGitStatus(gitRunner(opts.cwd)),
    onChange: setGit,
    intervalMs: GIT_POLL_MS,
  });
  void gitWatch.refresh();
  const [rigUpdated, setRigUpdated] = createSignal(false);
  let sourceWatch: FSWatcher | undefined;
  try {
    if (opts.sourceDir) {
      sourceWatch = watch(opts.sourceDir, { recursive: true }, () => setRigUpdated(true));
    }
  } catch (error) {
    debug.write("warn", `source watch off: ${error instanceof Error ? error.message : error}`);
  }
  let username: string | undefined;
  try {
    username = userInfo().username;
  } catch {
    username = undefined;
  }
  const redactDictionary = buildDictionary({
    home: homedir(),
    username,
    hostname: hostname(),
    cwd: opts.cwd,
    projectRoot,
    identity,
    branch,
  });
  const redactSaved = readRedact(redactPath(home));
  const warn = (message: string) => debug.write("warn", message);
  const [updateStatus, setUpdateStatus] = createSignal<UpdateStatus>({
    progress: { phase: "idle" },
  });
  const updater = opts.updater?.({
    mode: config.updates.mode,
    onChange: setUpdateStatus,
    log: warn,
  });
  const files = openProjectFiles({ home, projectRoot, warn, watchNotes: opts.watchNotes });
  const { notes, loops } = files;
  const launchLocal = runner ? opts.launchLocal : undefined;
  const runs = createRunRecorder({ root: home, cwd: opts.cwd, pid: process.pid });
  const claudePath = opts.env.CLAUDE_CODE_EXECUTABLE;
  const store = housekeepingStore(home);
  const ask =
    opts.askHousekeeping ??
    (claudePath
      ? askClaude({ path: claudePath, env: sideEnv(opts.env), cwd: store.dir })
      : undefined);
  const housekeeping = ask
    ? startHousekeeping({
        store,
        ask,
        configDir: claudeConfigDir(opts.env),
        env: opts.env,
        project: root ? await mainWorktree(gitRun, root) : opts.cwd,
        dailyUsd: config.housekeeping.dailyUsd,
        isHandoffRequest: isHandoffPrompt,
        busy: () => tabs.model.tabs().tabs.some((t) => t.status === "running"),
        warn,
      })
    : undefined;
  const probes = opts.launchUsage
    ? createProbes({ home, launch: opts.launchUsage, warn })
    : undefined;
  const tabs = createTabManager({
    ...(probes ? { usage: probes.usage, context: probes.context } : {}),
    launch: opts.launch,
    cwd: opts.cwd,
    systemAppend: files.instruction,
    pluginDirs: () => bundle.dirs,
    projectRoot,
    claudeModel: config.claude.model,
    onWarn: warn,
    onEvents: (batch) => {
      if (batch.some(changesFiles)) void gitWatch.refresh();
    },
    onEmpty: () => quit(),
    persist: { root: home, onError: (message) => debug.write("warn", message) },
    runs,
    ...(housekeeping ? { onSessions: housekeeping.seen } : {}),
    ...(runner
      ? {
          observer: {
            runner,
            model: config.observer.model,
            openLoops: config.observer.openLoops,
            onSkip: (reason: string) => debug.write("warn", `observer skipped a reply: ${reason}`),
          },
        }
      : {}),
    ...(launchLocal && runner
      ? { local: localProfile({ home, runner, launch: launchLocal, config: config.local }) }
      : {}),
    // OSC 9/777/99 through OpenTUI's output queue (it wraps for tmux passthrough itself). A raw BEL
    // written beside the native renderer could land inside a frame, so Rig sends none.
    onWaitingStart: (tabId) => {
      const tab = tabs.model.tabs().tabs.find((t) => t.id === tabId);
      try {
        renderer.triggerNotification(`${tab?.title ?? "claude"} needs you`, "rig");
      } catch (error) {
        // A notification must never break the request that triggered it (it runs inside the
        // event-log listener). OpenTUI throws InvalidPhase on renderers that can't notify.
        debug.write(
          "warn",
          `notification failed: ${error instanceof Error ? error.message : error}`,
        );
      }
    },
  });

  const shutdown = createShutdown({
    controllers: () => [
      ...tabs.controllers(),
      ...[probes, housekeeping].filter((s) => s !== undefined),
    ],
    flushers: [() => tabs.flush()],
    destroyRenderer: async () => {
      gitWatch.stop();
      files.stop();
      sourceWatch?.close();
      updater?.stop();
      if (!renderer.isDestroyed) renderer.destroy();
      // OpenTUI: await `closed` after destroy() before process.exit(), or the terminal restore
      // sequences (cursor, alternate screen, mouse) can be lost (renderer.d.ts, 0.8.1).
      await renderer.closed;
      restoreConsole();
      uninstall();
    },
    stopServices: () => {
      // No "stopped" frame flashing in the panel while Rig quits.
      stopRunnerWatch();
      return reloading ? undefined : runner?.stop();
    },
    exit: opts.exit ?? ((code) => process.exit(code)),
    report: (message) => process.stderr.write(`${message}\n`),
  });
  if (opts.installSignals ?? true) uninstall = shutdown.install();
  quit = () => void shutdown.run(0);

  const activeId = () => tabs.model.active()?.id ?? "";
  const { actions, reportError } = createActions({
    tabs,
    config,
    home,
    cwd: opts.cwd,
    files,
    runner,
    projectRoot,
    projectConfig,
    pressCtrlC: () => shutdown.pressCtrlC(),
    quit,
    reload: opts.reloadFile
      ? () => {
          try {
            writeFileSync(opts.reloadFile ?? "", runs.id);
          } catch (error) {
            warn(`reload file: ${error instanceof Error ? error.message : error}`);
          }
          reloading = true;
          void shutdown.run(RELOAD_EXIT);
        }
      : undefined,
    log: (level, message) => debug.write(level, message),
  });

  const claudeRun = opts.claudeRun ?? (claudePath ? claudeRunner(claudePath, opts.env) : undefined);
  // The HUD's version line fills in after the first frame.
  const [build, setBuild] = createSignal<BuildInfo>({ commit: BUILT_COMMIT });
  if (opts.sourceDir) {
    void readCommit(gitRunner(opts.sourceDir)).then((commit) =>
      setBuild((b) => ({ ...b, commit })),
    );
  }
  if (claudeRun) {
    void readClaudeVersion(claudeRun).then((claude) => setBuild((b) => ({ ...b, claude })));
  }
  const pluginOffer = claudeRun
    ? offerMissingPlugins({
        home,
        run: claudeRun,
        warn,
        notify: (notices) => tabs.log(activeId())?.appendAll(noticeEvents(notices)),
      })
    : () => undefined;

  const restored = opts.restoreRunId
    ? readRuns(home).find((r) => r.id === opts.restoreRunId && r.tabs.length > 0)
    : undefined;
  void (
    restored
      ? tabs
          .restoreRun(restored)
          .then((id) =>
            tabs
              .log(id ?? activeId())
              ?.appendAll(noticeEvents([...startupNotices, "Rig reloaded."])),
          )
      : tabs.open({
          resumeSessionId: opts.resumeSessionId,
          notices: startupNotices,
        })
  ).catch(reportError);
  await render(
    () => (
      <App
        tabs={tabs.model}
        theme={theme}
        motion={config.theme.motion !== "off"}
        project={basename(opts.cwd)}
        configWarnings={warnings.length}
        {...(projectConfig ? { projectConfig } : {})}
        pluginOffer={pluginOffer}
        {...(housekeeping ? { housekeeping } : {})}
        git={git}
        notes={notes}
        loops={loops}
        runner={runnerState}
        {...(runner ? {} : { observerNote: OBSERVER_NOTE })}
        limits={tabs.limits}
        breakdown={tabs.breakdown}
        rigUpdated={rigUpdated}
        {...(updater ? { updates: { ...updater, status: updateStatus } } : {})}
        build={build}
        score={{ path: scorePath(projectRoot), onError: warn }}
        layout={{
          initial: readLayout(layoutPath(home)),
          save: (l) => {
            try {
              writeLayout(layoutPath(home), l);
            } catch (error) {
              debug.write(
                "warn",
                `layout not saved: ${error instanceof Error ? error.message : error}`,
              );
            }
          },
        }}
        redact={{
          initial: redactSaved.state,
          recovered: redactSaved.recovered,
          dictionary: redactDictionary,
          save: (state: RedactState) => {
            try {
              writeRedact(redactPath(home), state);
            } catch (error) {
              debug.write(
                "warn",
                `redact state not saved: ${error instanceof Error ? error.message : error}`,
              );
            }
          },
        }}
        actions={actions}
        thresholds={config.health}
        imageProtocol={config.images.protocol}
      />
    ),
    renderer,
  );
  if (opts.onScreen) {
    renderer.once(CliRenderEvents.FRAME, opts.onScreen);
    renderer.requestRender();
  }

  return { tabs, debug, shutdown };
}

const noticeEvents = (messages: string[]) =>
  messages.map((message): RigEventBody => ({ type: "notice", message }));

/** A turn ending or a tool finishing may have changed the working tree. */
const changesFiles = (e: RigEvent) =>
  e.type === "turn_end" ||
  (e.type === "tool_call_update" && (e.status === "completed" || e.status === "failed"));

/** Rig's own debug log goes to disk only with RIG_DEBUG=1, next to the adapter logs. */
function debugLogPath(env: Record<string, string | undefined>): string | undefined {
  if (env.RIG_DEBUG !== "1") return undefined;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return join(homedir(), ".rig", "logs", `rig-${stamp}-${process.pid}.log`);
}
