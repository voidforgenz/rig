import { ManualClock } from "@opentui/core/testing";
import { testRender } from "@opentui/solid";
import { createSignal } from "solid-js";
import type { Attachment, Loaded } from "../../src/attach/load.ts";
import type { HealthThresholds } from "../../src/detectors/health.ts";
import type { GitStatus } from "../../src/git/status.ts";
import type { ColorDepth, ThemeMode } from "../../src/persist/config.ts";
import { DEFAULT_LAYOUT, type Layout } from "../../src/persist/layout.ts";
import type { RunSummary } from "../../src/persist/run-summaries.ts";
import type { BuildInfo } from "../../src/platform/build-info.ts";
import type { Dictionary, RedactState } from "../../src/privacy/redact.ts";
import type { RunnerState } from "../../src/runner/runner.ts";
import { createEventLog, type EventLog } from "../../src/state/event-log.ts";
import type { RigEventBody, SessionSummary } from "../../src/state/events.ts";
import type { Notes } from "../../src/state/notes.ts";
import type { QuestionAnswer } from "../../src/state/question-form.ts";
import { buildDictionary } from "../../src/state/redact-dictionary.ts";
import type {
  Draft,
  Housekeeping,
  LocalModels,
  RigActions,
  Updates,
} from "../../src/ui/actions.ts";
import { App } from "../../src/ui/app.tsx";
import { createSessionView } from "../../src/ui/session-view.ts";
import { createTabsModel } from "../../src/ui/tabs-model.ts";
import { createTheme } from "../../src/ui/theme/theme.ts";
import { READY } from "./fake-runner.ts";

/** Rows the top HUD takes; the panel starts after the header row plus these. */
export const HUD_ROWS = 6;
export const SID = "m";

export interface ActionLog {
  prompts: string[];
  /** The key of each message asked back, and what each send-now held: keys, then the draft. */
  takeBacks: string[];
  sendNows: Array<[readonly string[], string]>;
  /** The images sent with each prompt, in the same order as `prompts`. */
  promptImages: Attachment[][];
  /** The paths of each paste Rig tried to attach. */
  attached: string[][];
  notices: string[];
  cancels: number;
  permissions: Array<[string, string]>;
  ctrlC: number;
  quits: number;
  relaunches: number;
  answers: Array<[string, QuestionAnswer]>;
  configs: Array<[string, string]>;
  newTabs: number;
  resumes: string[];
  closes: number;
  clears: number;
  handoffs: number;
  continues: string[];
  localOpens: string[];
  localSwitches: string[];
  /** URLs opened by clicking a link in Claude's text. */
  urls: string[];
  recaps: Array<[string, number | undefined, number]>;
  runRestores: string[];
  tabRestores: Array<[string, number]>;
  freshStarts: Array<[string, number | undefined]>;
  sessionFreshStarts: string[];
  freshCloses: number;
  reloads: number;
  /** Each /notes save's text. */
  notesSaves: string[];
  /** Times y was pressed on the project-config window. */
  trusts: number;
  pluginInstalls: number;
  pluginDeclines: number;
  /** The limit each listRuns call passed (undefined: all). */
  runLimits: Array<number | undefined>;
}

/** Mounts the whole app on a test renderer over an event log the test appends to. */
export async function mountApp(
  opts: {
    width?: number;
    height?: number;
    events?: RigEventBody[];
    mode?: ThemeMode;
    depth?: ColorDepth;
    /** The 90 ms frame clock and animated chrome; off by default so frames stay deterministic. */
    motion?: boolean;
    now?: () => number;
    /** Terminal reports modifiers on Enter (kitty / CSI u), e.g. tmux with extended-keys. */
    kittyKeyboard?: boolean;
    /** What listSessions resolves with (resume picker). */
    sessions?: SessionSummary[];
    handoffDraft?: string;
    thresholds?: HealthThresholds;
    /** The git line's status; no line when absent. */
    git?: GitStatus;
    /** The project notes; empty when absent. */
    notes?: Notes;
    /** Rig's own source changed since launch. */
    rigUpdated?: boolean;
    /** Rig's commit and Claude Code's version; the version alone when absent. */
    build?: BuildInfo;
    /** The model server's state; absent means ready. */
    runner?: RunnerState;
    /** No model server at all, as when the observer is off. */
    noRunner?: boolean;
    /** What localModels resolves with, or rejects with when an Error. */
    localModels?: LocalModels | Error;
    /** What listRuns resolves with (/resume), or rejects with when an Error; capped by a limit. */
    runs?: RunSummary[] | Error | Promise<RunSummary[]>;
    /** The project's open loops for the start screen. */
    loops?: string[];
    /** What attaching a pasted path gives; by default an image named after the file. */
    attach?: (path: string) => Loaded;
    /** Sent images the active tab still has the bytes for, by id. */
    images?: Record<string, Attachment>;
    /** What Ctrl+V finds on the clipboard. */
    clipboard?: Loaded;
    /** What taking back a message gives; too late when absent. */
    takeBack?: (key: string) => Draft | undefined;
    /** What a send-now could not send. */
    unsent?: Draft;
    /** The saved panel layout; the defaults when absent. */
    layout?: Layout;
    /** The clock the tab log stamps events with; 1000 ms by default. */
    logNow?: () => number;
    /** Where the project score lives (a temp file in tests); not kept when absent. */
    score?: { path: string; onError?(message: string): void };
    /** Redacted mode's saved state (off with Default when absent) and whether it was recovered. */
    redact?: { initial?: RedactState; recovered?: boolean; dictionary?: Dictionary };
    /** The project name the header shows; `acme-api` when absent. */
    project?: string;
    /** The project's own `.rig/config.toml` as boot read it; none when absent. */
    projectConfig?: { path: string; text: string; trusted: boolean };
    /** What trustProjectConfig answers: whether the trust was written. */
    trustWrites?: boolean;
    /** The missing plugins Rig offers to install; no offer when absent. */
    pluginOffer?: string[];
    housekeeping?: Housekeeping;
    /** The updater's face; none, as from source, when absent. */
    updates?: Updates;
  } = {},
) {
  const notified: string[] = [];
  const savedLayouts: Layout[] = [];
  const savedRedact: RedactState[] = [];
  const [notes, setNotes] = createSignal<Notes>(opts.notes ?? { text: "" });
  const [loops, setLoops] = createSignal<string[]>(opts.loops ?? []);
  const [runner, setRunner] = createSignal<RunnerState>(opts.runner ?? READY);
  const tabs = createTabsModel({ onWaitingStart: (id) => notified.push(id) });
  const tabLogs = new Map<string, { log: EventLog; sessionId: string }>();
  /** Adds a tab with its own log, as the tab manager would; it becomes active. */
  const addTab = (
    id: string,
    sessionId: string,
    events: RigEventBody[] = [],
    localModel?: string,
  ) => {
    const tabLog: EventLog = createEventLog({ now: opts.logNow ?? (() => 1_000) });
    tabLog.append({ type: "session_ready", sessionId, configOptions: MODEL_AND_MODE });
    tabLog.appendAll(events);
    const tabView = createSessionView(tabLog, { sessionId, schedule: (run) => run() });
    tabs.add(id, tabLog, tabView, localModel);
    tabLogs.set(id, { log: tabLog, sessionId });
    return { log: tabLog, view: tabView };
  };
  const { log, view } = addTab("t1", SID, opts.events);
  const calls: ActionLog = {
    prompts: [],
    takeBacks: [],
    sendNows: [],
    promptImages: [],
    attached: [],
    notices: [],
    cancels: 0,
    permissions: [],
    ctrlC: 0,
    quits: 0,
    relaunches: 0,
    answers: [],
    configs: [],
    newTabs: 0,
    resumes: [],
    closes: 0,
    clears: 0,
    handoffs: 0,
    continues: [],
    localOpens: [],
    localSwitches: [],
    urls: [],
    recaps: [],
    runRestores: [],
    tabRestores: [],
    freshStarts: [],
    sessionFreshStarts: [],
    freshCloses: 0,
    reloads: 0,
    notesSaves: [],
    trusts: 0,
    pluginInstalls: 0,
    pluginDeclines: 0,
    runLimits: [],
  };
  const pluginOffer = opts.pluginOffer
    ? {
        names: opts.pluginOffer,
        install: () => void calls.pluginInstalls++,
        decline: () => void calls.pluginDeclines++,
      }
    : undefined;
  const actions: RigActions = {
    prompt: (text, images = []) => {
      calls.prompts.push(text);
      calls.promptImages.push(images);
    },
    takeBack: async (key) => {
      calls.takeBacks.push(key);
      return opts.takeBack?.(key);
    },
    sendNow: async (keys, extra) => {
      calls.sendNows.push([keys, extra.text]);
      return opts.unsent;
    },
    attachPaths: async (paths) => {
      calls.attached.push(paths);
      return paths.map((path) => (opts.attach ?? testImage)(path));
    },
    attachClipboard: async () => opts.clipboard,
    notice: (message) => void calls.notices.push(message),
    imageOf: (id) => opts.images?.[id],
    cancel: () => void calls.cancels++,
    respondPermission: (id, option) => void calls.permissions.push([id, option]),
    pressCtrlC: () => {
      calls.ctrlC++;
      return "armed";
    },
    quit: () => void calls.quits++,
    reload: () => void calls.reloads++,
    trustProjectConfig: () => {
      calls.trusts++;
      return opts.trustWrites ?? true;
    },
    // Saves as boot does: the notes signal takes the new text.
    saveNotes: (text) => {
      calls.notesSaves.push(text);
      setNotes({ text, editedAt: 13_000 });
    },
    relaunch: () => void calls.relaunches++,
    answerQuestion: (id, answer) => void calls.answers.push([id, answer]),
    setConfigOption: (id, value) => void calls.configs.push([id, value]),
    newTab: () => void calls.newTabs++,
    resume: (id) => void calls.resumes.push(id),
    listSessions: async () => opts.sessions ?? [],
    showRecap: (tabId, lastInputAt, now) => void calls.recaps.push([tabId, lastInputAt, now]),
    closeTab: () => void calls.closes++,
    clear: () => void calls.clears++,
    handoffDraft: async () => {
      calls.handoffs++;
      return opts.handoffDraft ?? "";
    },
    continueWith: (draft) => void calls.continues.push(draft),
    localModels: async () => {
      const models = opts.localModels ?? { models: [], preferred: "" };
      if (models instanceof Error) throw models;
      return models;
    },
    openLocal: (model) => void calls.localOpens.push(model),
    switchLocalModel: (model) => void calls.localSwitches.push(model),
    openUrl: (url) => void calls.urls.push(url),
    listRuns: async (limit) => {
      calls.runLimits.push(limit);
      const runs = opts.runs ?? [];
      if (runs instanceof Error) throw runs;
      if (runs instanceof Promise) return runs;
      return limit === undefined ? runs : runs.slice(0, limit);
    },
    restoreRun: (id) => void calls.runRestores.push(id),
    restoreTab: (id, index) => void calls.tabRestores.push([id, index]),
    freshStartFrom: (id, index) => void calls.freshStarts.push([id, index]),
    freshStartFromSession: (id) => void calls.sessionFreshStarts.push(id),
    // Closes the offer as the tab manager would.
    closeFreshStart: () => {
      calls.freshCloses++;
      const tab = tabLogs.get(tabs.active()?.id ?? "");
      tab?.log.append({ type: "fresh_start", sessionId: tab.sessionId, phase: "closed" });
    },
  };
  const theme = createTheme(opts.mode ?? "dark", opts.depth ?? "truecolor");
  const clock = new ManualClock();
  const setup = await testRender(
    () => (
      <App
        tabs={tabs}
        theme={theme}
        motion={opts.motion ?? false}
        project={opts.project ?? "acme-api"}
        git={() => opts.git}
        notes={notes}
        loops={loops}
        runner={opts.noRunner ? undefined : runner}
        rigUpdated={() => opts.rigUpdated ?? false}
        build={() => opts.build ?? {}}
        actions={actions}
        redact={{
          initial: opts.redact?.initial ?? { on: false, switches: ["me"] },
          recovered: opts.redact?.recovered ?? false,
          dictionary:
            opts.redact?.dictionary ??
            buildDictionary({
              home: "/Users/tess",
              username: "tess",
              hostname: "tess-mbp.local",
              cwd: "/Users/tess/code/acme",
              projectRoot: "/Users/tess/code/acme",
              identity: { remotes: [] },
            }),
          save: (state) => void savedRedact.push(state),
        }}
        layout={{ initial: opts.layout ?? DEFAULT_LAYOUT, save: (l) => void savedLayouts.push(l) }}
        now={opts.now ?? (() => 13_000)}
        {...(opts.thresholds ? { thresholds: opts.thresholds } : {})}
        {...(opts.score ? { score: opts.score } : {})}
        {...(opts.projectConfig ? { projectConfig: opts.projectConfig } : {})}
        {...(opts.housekeeping ? { housekeeping: opts.housekeeping } : {})}
        {...(opts.updates ? { updates: opts.updates } : {})}
        {...(pluginOffer ? { pluginOffer: () => pluginOffer } : {})}
      />
    ),
    {
      width: opts.width ?? 120,
      height: opts.height ?? 40,
      clock,
      exitOnCtrlC: false,
      kittyKeyboard: opts.kittyKeyboard ?? false,
    },
  );
  await setup.renderOnce();
  const frame = async () => {
    await setup.renderOnce();
    return setup.captureCharFrame();
  };
  /** A lone ESC is held for OpenTUI's 20 ms escape timeout before it becomes a key. */
  const pressEsc = () => {
    setup.mockInput.pressEscape();
    clock.advance(25);
  };
  /**
   * Renders until the frame matches. Finished markdown blocks are parsed off the render clock, so
   * this polls in real time, bounded.
   */
  const frameWhere = async (predicate: (frame: string) => boolean, timeoutMs = 2000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const f = await frame();
      if (predicate(f) || Date.now() > deadline) return f;
      await Bun.sleep(5);
    }
  };
  /**
   * With the panel focused, presses ↓ (or ↑) until the cursor row shows `text`, past the section
   * title bands; gives up after a full lap. Returns the frame.
   */
  const walkPanelTo = async (text: string, arrow: "up" | "down" = "down") => {
    let f = await frame();
    for (let i = 0; i < 40 && !f.includes(`› ${text}`); i++) {
      setup.mockInput.pressArrow(arrow);
      f = await frame();
    }
    return f;
  };
  /**
   * Clicks each named section's folded pill open, as the developer would: empty and all-clear
   * sections fold on their own. A name with no pill is left as it is. Returns the frame.
   */
  const openSections = async (...names: string[]) => {
    for (const name of names) {
      const lines = (await frame()).split("\n");
      const y = lines.findIndex((l) => new RegExp(`│ +▸ ${name} `).test(l));
      if (y < 0) continue;
      await setup.mockMouse.click((lines[y] ?? "").indexOf(`▸ ${name}`) + 2, y);
    }
    return frame();
  };
  return {
    setup,
    log,
    view,
    walkPanelTo,
    openSections,
    tabs,
    addTab,
    notified,
    savedLayouts,
    savedRedact,
    calls,
    frame,
    frameWhere,
    theme,
    pressEsc,
    clock,
    /** The notes file changing on disk, as the watcher reports it. */
    setNotes,
    /** The model server changing state. */
    setRunner,
    /** open-loops.md changing on disk, as the watcher reports it. */
    setLoops,
  };
}

/** A real 1x1 PNG, base64. */
export const PNG_1X1 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

/** An attachment named after the path's file, id `id:<name>`. */
export function testImage(path: string): Loaded {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return {
    ok: true,
    attachment: {
      id: `id:${name}`,
      name,
      mimeType: "image/png",
      width: 2576,
      height: 1610,
      data: PNG_1X1,
    },
  };
}

export const MODEL_AND_MODE = [
  {
    id: "model",
    name: "Model",
    currentValue: "opus",
    options: [
      { value: "opus", name: "Opus 5.5" },
      { value: "sonnet", name: "Sonnet 5.5" },
    ],
  },
  {
    id: "mode",
    name: "Mode",
    currentValue: "default",
    options: [
      { value: "default", name: "Manual" },
      { value: "plan", name: "Plan" },
    ],
  },
];

export function permission(toolCallId = "tc1"): RigEventBody {
  return {
    type: "permission_request",
    sessionId: SID,
    toolCallId,
    title: "pnpm prisma migrate dev",
    toolName: "Bash",
    toolKind: "execute",
    content: [],
    isPlanApproval: false,
    options: [
      { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
      { optionId: "reject", name: "Deny", kind: "reject_once" },
    ],
  };
}
