/**
 * Housekeeping's one worker: reads finished sessions, one at a time and only while Rig is idle, and
 * keeps what Claude proposes until the user decides. Off until turned on. It reads only what was said
 * while the session was open in a Claude tab of Rig and housekeeping was on, so each session's record
 * holds those times. It never writes a memory by itself.
 */
import {
  type HousekeepingState,
  type HousekeepingStore,
  isSessionId,
  lastPeriod,
  type Proposal,
  type SeenSession,
} from "../persist/housekeeping.ts";
import { realTimers, type Timers } from "../platform/timers.ts";
import {
  type Folder,
  memoryExists,
  memoryFolder,
  readIndex,
  type SavedMemory,
  saveMemory,
  undoMemory,
} from "./memory.ts";
import { type Ask, CallFailed } from "./model.ts";
import { question, readAnswer, SYSTEM } from "./propose.ts";
import { findTranscript, readTranscript } from "./transcript.ts";

/** Between looks for a finished session. */
export const LOOK_MS = 60_000;
/** After a call that failed. */
export const RETRY_MS = 10 * 60_000;
export const MAX_WAITING = 10;
export const MAX_PER_DAY = 3;
const MAX_CALL_USD = 0.05;
/** Below this a call would only be cut short. */
const MIN_CALL_USD = 0.02;
/** What a call that never said its cost is counted as; most cost less. */
const UNKNOWN_USD = 0.01;
/** Between checks, during a call, that no other window turned housekeeping off. */
const WATCH_MS = 500;
/** Failures on one session before it is skipped, and in a row before housekeeping pauses. */
const SESSION_FAILURES = 2;
const FAILURES_TO_PAUSE = 3;

/** A session on screen. */
export interface OpenSession {
  sessionId: string;
  /** On a local model: its text stays on this machine. */
  local: boolean;
  /** It began with a handoff text as its first prompt. */
  handedOff?: boolean;
}

export interface Keeper {
  state(): HousekeepingState;
  subscribe(listener: (state: HousekeepingState) => void): () => void;
  /** Reads what other Rig windows changed. */
  refresh(): void;
  /** Every session on screen now, from the moment it opens. */
  seen(sessions: readonly OpenSession[]): void;
  turnOn(): void;
  turnOff(): void;
  pause(paused: boolean): void;
  /** Each throws with the reason when it can't. */
  accept(id: string): void;
  reject(id: string): void;
  undo(): void;
  /** Looks for work now; resolves when that look is done. */
  look(): Promise<void>;
  shutdown(): Promise<void>;
}

export function createKeeper(opts: {
  store: HousekeepingStore;
  ask: Ask;
  /** Claude Code's config folder. */
  configDir: string;
  env: Record<string, string | undefined>;
  /** This window's project: the main worktree, or the working directory outside a repository. */
  project: string;
  dailyUsd: number;
  /** Whether a prompt is Rig's own request for a handoff text. */
  isHandoffRequest?(text: string): boolean;
  /** A turn is running, so this is not the moment. */
  busy(): boolean;
  warn(message: string): void;
  now?: () => number;
  timers?: Timers;
}): Keeper {
  const { store, warn, dailyUsd } = opts;
  const now = opts.now ?? Date.now;
  const timers = opts.timers ?? realTimers;
  const listeners = new Set<(state: HousekeepingState) => void>();
  let open: readonly OpenSession[] = [];
  /** Sessions whose current period this window is keeping up to date. */
  const noting = new Set<string>();
  /** The `since` of the settings those periods began under. */
  let notedSince: number | undefined;
  let accepted: { proposal: Proposal; saved: SavedMemory } | undefined;
  let note: string | undefined;
  let failuresInARow = 0;
  let waitUntil = 0;
  let timer: unknown;
  let call: AbortController | undefined;
  let working: Promise<void> | undefined;
  let closed = false;

  const read = (): HousekeepingState => {
    const settings = store.settings();
    const all = store.proposals(now());
    const waiting = all.filter((p) => p.status === "waiting");
    // This project's first: the user has it in mind.
    waiting.sort((a, b) => Number(b.project === opts.project) - Number(a.project === opts.project));
    return {
      ...settings,
      waiting,
      monthUsd: store.spent(startOf("month")),
      full: waiting.length >= MAX_WAITING,
      ...(accepted ? { undoable: accepted.proposal.name } : {}),
      ...(note === undefined ? {} : { note }),
    };
  };
  /** Trouble with a file of housekeeping's own must not stop Rig. */
  const safely = (run: () => void) => {
    try {
      run();
    } catch (error) {
      warn(`housekeeping: ${error instanceof Error ? error.message : error}`);
    }
  };
  let state: HousekeepingState = {
    on: false,
    paused: false,
    waiting: [],
    monthUsd: 0,
    full: false,
  };
  safely(() => {
    state = read();
  });
  const refresh = () => {
    safely(() => {
      state = read();
    });
    for (const listener of listeners) listener(state);
  };

  function startOf(period: "day" | "month"): number {
    const d = new Date(now());
    return new Date(d.getFullYear(), d.getMonth(), period === "day" ? d.getDate() : 1).getTime();
  }

  /** Turned on, and not paused, here or in another window. */
  const active = () => {
    const { on, paused } = store.settings();
    return !closed && on && !paused;
  };

  /** Moves the end of a session's current period to now. */
  const extend = (sessionId: string) => {
    const session = store.session(sessionId);
    if (!session) return;
    const last = lastPeriod(session);
    store.saveSession({
      ...session,
      periods: [...session.periods.slice(0, -1), { from: last.from, to: now() }],
    });
  };

  /**
   * Brings the records up to date with the screen. Runs on every change and once a minute, so after
   * a crash, or a pause in another window, a record ends at most a minute early and never late.
   */
  const track = () => {
    if (!active()) return noting.clear();
    // Paused and resumed in another window since: those periods ended when last written.
    const { since } = store.settings();
    if (since !== notedSince) noting.clear();
    notedSince = since;
    const shown = new Map(
      open.filter((s) => !s.local && isSessionId(s.sessionId)).map((s) => [s.sessionId, s]),
    );
    for (const id of noting) {
      extend(id);
      if (!shown.has(id)) noting.delete(id);
    }
    for (const [sessionId, { handedOff }] of shown) {
      const known = store.session(sessionId);
      if (noting.has(sessionId) && known) continue;
      noting.add(sessionId);
      const periods = [...(known?.periods ?? []), { from: now(), to: now() }];
      store.saveSession({
        failures: 0,
        ...(handedOff ? { handedOff } : {}),
        ...known,
        sessionId,
        project: opts.project,
        periods,
      });
    }
  };

  /** Nothing may start: off or paused, over a limit, or busy. */
  const mayWork = () => {
    if (!active() || opts.busy() || now() < waitUntil) return false;
    if (dailyUsd - store.spent(startOf("day")) < Math.min(MIN_CALL_USD, dailyUsd)) return false;
    return store.proposals(now()).filter((p) => p.status === "waiting").length < MAX_WAITING;
  };

  const madeToday = (project: string) =>
    store.proposals(now()).filter((p) => p.project === project && p.at >= startOf("day")).length;

  /** The first finished session, in a project not at its day's limit. */
  const nextSession = (): { session: SeenSession; file: string } | undefined => {
    const sessions = store.sessions();
    const onScreen = store.openSessions(new Set(sessions.map((s) => s.sessionId)));
    // This window's run record can trail its tabs.
    for (const { sessionId } of open) onScreen.add(sessionId);
    for (const session of sessions) {
      if (onScreen.has(session.sessionId) || madeToday(session.project) >= MAX_PER_DAY) continue;
      const file = findTranscript(opts.configDir, session.sessionId);
      if (file !== undefined) return { session, file };
      // Closed before anything was said.
      store.forgetSession(session.sessionId);
    }
    return undefined;
  };

  /** Drops the periods just read; the session may have been opened again meanwhile. */
  const finish = (session: SeenSession) => {
    const current = store.session(session.sessionId);
    const until = lastPeriod(session).to;
    const rest = current?.periods.filter((p) => p.from > until) ?? [];
    if (current && rest.length > 0) store.saveSession({ ...current, periods: rest, failures: 0 });
    else store.forgetSession(session.sessionId);
  };

  const fail = (session: SeenSession, reason: string) => {
    warn(`housekeeping: ${reason}`);
    waitUntil = now() + RETRY_MS;
    if (session.failures + 1 >= SESSION_FAILURES) finish(session);
    else {
      const current = store.session(session.sessionId);
      if (current) store.saveSession({ ...current, failures: session.failures + 1 });
    }
    if (++failuresInARow >= FAILURES_TO_PAUSE) {
      store.saveSettings({ on: true, paused: true, problem: reason });
    }
  };

  /** Asks Claude, and books what it cost whether or not it worked. */
  const ask = async (project: string, prompt: string, signal: AbortSignal): Promise<string> => {
    const maxUsd = Math.min(MAX_CALL_USD, dailyUsd - store.spent(startOf("day")));
    let usd = Math.min(UNKNOWN_USD, maxUsd);
    try {
      const reply = await opts.ask({ system: SYSTEM, prompt, maxUsd, signal });
      usd = reply.usd;
      return reply.text;
    } catch (error) {
      if (error instanceof CallFailed && error.usd !== undefined) usd = error.usd;
      throw error;
    } finally {
      if (usd > 0) store.addSpend({ at: now(), usd, project });
    }
  };

  const work = async (signal: AbortSignal) => {
    const next = mayWork() ? nextSession() : undefined;
    if (!next) return;
    const { session, file } = next;
    const transcript = await readTranscript(file, session.periods, {
      ...(opts.isHandoffRequest ? { isRequest: opts.isHandoffRequest } : {}),
      first: session.handedOff === true,
    });
    if (transcript.text === undefined || transcript.cwd === undefined) return finish(session);
    const folder: Folder = memoryFolder({
      configDir: opts.configDir,
      env: opts.env,
      projectRoot: session.project,
      session: { file, cwd: transcript.cwd },
    });
    if (!folder.ok) {
      note = `Skipped a session: ${folder.reason}.`;
      return finish(session);
    }
    const { dir } = folder;
    const all = store.proposals(now()).filter((p) => p.project === session.project);
    const known = {
      index: readIndex(dir),
      waiting: all.filter((p) => p.status === "waiting"),
      rejected: all.filter((p) => p.status === "rejected"),
    };
    const prompt = question(transcript.text, known);
    // Reading took a while: ask again before anything is sent.
    if (signal.aborted || !mayWork()) return;
    try {
      const text = await ask(session.project, prompt, signal);
      if (signal.aborted || !active()) return;
      const fresh = readAnswer(text, { ...known, exists: (name) => memoryExists(dir, name) });
      const room = Math.min(
        MAX_PER_DAY - madeToday(session.project),
        MAX_WAITING - store.proposals(now()).filter((p) => p.status === "waiting").length,
      );
      for (const memory of fresh.slice(0, Math.max(0, room))) {
        const id = crypto.randomUUID();
        const { project } = session;
        store.saveProposal({ id, ...memory, status: "waiting", at: now(), project, dir });
      }
      failuresInARow = 0;
      note = undefined;
      finish(session);
    } catch (error) {
      // Turned off or paused, here or in another window: not a failure, and nothing to write down.
      if (signal.aborted || !active()) return;
      fail(session, error instanceof Error ? error.message : String(error));
    }
  };

  const lookOnce = async () => {
    const mine = new AbortController();
    call = mine;
    const watch = setInterval(() => {
      safely(() => {
        if (!active()) mine.abort();
      });
    }, WATCH_MS);
    try {
      track();
      if (mayWork()) await store.exclusive(() => work(mine.signal));
    } catch (error) {
      warn(`housekeeping: ${error instanceof Error ? error.message : error}`);
    } finally {
      clearInterval(watch);
    }
    if (!closed) refresh();
  };

  const look = (): Promise<void> => {
    working ??= lookOnce().finally(() => {
      working = undefined;
    });
    return working;
  };

  const schedule = () => {
    timer = timers.set(() => {
      void look().then(() => {
        if (!closed) schedule();
      });
    }, LOOK_MS);
  };
  schedule();

  const waitingOne = (id: string) => {
    const found = store.proposals(now()).find((p) => p.id === id && p.status === "waiting");
    if (!found) throw new Error("already decided in another window");
    return found;
  };
  /** Runs a change, then shows the result whether or not it worked. */
  const change = (run: () => void) => {
    try {
      run();
    } finally {
      refresh();
    }
  };

  return {
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    refresh,
    seen(sessions) {
      open = sessions;
      safely(track);
    },
    turnOn: () =>
      change(() => {
        store.saveSettings({ on: true, paused: false, since: now() });
        failuresInARow = 0;
        waitUntil = 0;
        note = undefined;
        track();
      }),
    turnOff: () =>
      change(() => {
        store.saveSettings({ on: false, paused: false });
        call?.abort();
        track();
        for (const { sessionId } of store.sessions()) store.forgetSession(sessionId);
      }),
    pause: (paused) =>
      change(() => {
        // Turned off in another window: only the consent window turns it on again.
        if (!store.settings().on) return;
        // What was said up to now still counts.
        track();
        store.saveSettings({ on: true, paused, since: now() });
        if (paused) call?.abort();
        failuresInARow = 0;
        waitUntil = 0;
        track();
      }),
    accept: (id) =>
      change(() => {
        const proposal = waitingOne(id);
        const saved = saveMemory(proposal.dir, proposal);
        accepted = { proposal, saved };
        store.saveProposal({ ...proposal, status: "accepted", decidedAt: now() });
      }),
    reject: (id) =>
      change(() => {
        const proposal = waitingOne(id);
        // The name and description stay, so it isn't proposed again.
        store.saveProposal({ ...proposal, body: "", status: "rejected", decidedAt: now() });
      }),
    undo: () =>
      change(() => {
        if (!accepted) throw new Error("there is nothing to undo");
        const { proposal, saved } = accepted;
        undoMemory(saved);
        accepted = undefined;
        store.saveProposal(proposal);
      }),
    look,
    async shutdown() {
      safely(track);
      closed = true;
      timers.clear(timer);
      call?.abort();
      await working;
    },
  };
}
