/**
 * One tab's UI state: the event log folded through the pure reducers, exposed as Solid signals.
 * Streaming bursts are coalesced to at most one signal update per frame, and an
 * inactive (background) tab keeps reducing but never pushes a render.
 */
import { homedir } from "node:os";
import { type Accessor, batch, createSignal } from "solid-js";
import { type HealthState, initialHealth, reduceHealth } from "../detectors/health.ts";
import { initialRisk, type RiskConfig, type RiskState, reduceRisk } from "../detectors/risk.ts";
import { type ActivityState, initialActivity, reduceActivity } from "../state/activity.ts";
import {
  type AssumptionsState,
  initialAssumptions,
  reduceAssumptions,
} from "../state/assumptions.ts";
import { type ContextState, initialContext, reduceContext } from "../state/context.ts";
import type { EventLog } from "../state/event-log.ts";
import type { RigEvent } from "../state/events.ts";
import { type FreshStartState, initialFreshStart, reduceFreshStart } from "../state/fresh-start.ts";
import { initialObserver, type ObserverState, reduceObserver } from "../state/observer.ts";
import {
  initialSessionInfo,
  reduceSessionInfo,
  type SessionInfoState,
} from "../state/session-info.ts";
import { initialSubagents, reduceSubagents, type SubagentsState } from "../state/subagents.ts";
import { initialTasks, reduceTasks, type TasksState } from "../state/tasks.ts";
import { initialTranscript, reduceTranscript, type TranscriptState } from "../state/transcript.ts";
import { initialWaiting, reduceWaiting, type WaitingState } from "../state/waiting.ts";

export type Schedule = (run: () => void) => void;

/** ~30 fps. */
export const FRAME_MS = 33;
const nextFrame: Schedule = (run) => void setTimeout(run, FRAME_MS);

interface Slices {
  info: SessionInfoState;
  transcript: TranscriptState;
  subagents: SubagentsState;
  context: ContextState;
  waiting: WaitingState;
  risk: RiskState;
  health: HealthState;
  observer: ObserverState;
  assumptions: AssumptionsState;
  tasks: TasksState;
  freshStart: FreshStartState;
  activity: ActivityState;
}

export interface SessionView {
  info: Accessor<SessionInfoState>;
  transcript: Accessor<TranscriptState>;
  subagents: Accessor<SubagentsState>;
  context: Accessor<ContextState>;
  waiting: Accessor<WaitingState>;
  risk: Accessor<RiskState>;
  health: Accessor<HealthState>;
  observer: Accessor<ObserverState>;
  assumptions: Accessor<AssumptionsState>;
  tasks: Accessor<TasksState>;
  freshStart: Accessor<FreshStartState>;
  activity: Accessor<ActivityState>;
  setActive(active: boolean): void;
  /** The latest folded state, pushed or not: a background tab's is current here, not in its signals. */
  current(): Readonly<{ info: SessionInfoState; transcript: TranscriptState }>;
  /** Signal pushes so far (for the render-coalescing budget). */
  renders(): number;
  dispose(): void;
}

export function createSessionView(
  log: EventLog,
  opts: { sessionId?: string; schedule?: Schedule; active?: boolean; detectors?: RiskConfig } = {},
): SessionView {
  const schedule = opts.schedule ?? nextFrame;
  const detectors = opts.detectors ?? { cwd: process.cwd(), home: homedir() };
  const fold = (start: Slices, events: readonly RigEvent[]) => foldWith(start, events, detectors);
  let active = opts.active ?? true;
  let scheduled = false;
  let dirty = false;
  let renders = 0;
  let slices = fold(initialSlices(opts.sessionId ?? ""), log.all());

  const [info, setInfo] = createSignal(slices.info);
  const [transcript, setTranscript] = createSignal(slices.transcript);
  const [subagents, setSubagents] = createSignal(slices.subagents);
  const [context, setContext] = createSignal(slices.context);
  const [waiting, setWaiting] = createSignal(slices.waiting);
  const [risk, setRisk] = createSignal(slices.risk);
  const [health, setHealth] = createSignal(slices.health);
  const [observer, setObserver] = createSignal(slices.observer);
  const [assumptions, setAssumptions] = createSignal(slices.assumptions);
  const [tasks, setTasks] = createSignal(slices.tasks);
  const [freshStart, setFreshStart] = createSignal(slices.freshStart);
  const [activity, setActivity] = createSignal(slices.activity);

  const push = () => {
    dirty = false;
    renders++;
    batch(() => {
      setInfo(slices.info);
      setTranscript(slices.transcript);
      setSubagents(slices.subagents);
      setContext(slices.context);
      setWaiting(slices.waiting);
      setRisk(slices.risk);
      setHealth(slices.health);
      setObserver(slices.observer);
      setAssumptions(slices.assumptions);
      setTasks(slices.tasks);
      setFreshStart(slices.freshStart);
      setActivity(slices.activity);
    });
  };

  const unsubscribe = log.subscribe((events) => {
    const ready = events.find((e) => e.type === "session_ready");
    slices =
      ready && ready.sessionId !== slices.info.sessionId
        ? fold(initialSlices(ready.sessionId), log.all())
        : fold(slices, events);
    dirty = true;
    if (!active || scheduled) return;
    scheduled = true;
    schedule(() => {
      scheduled = false;
      if (active && dirty) push();
    });
  });

  return {
    info,
    transcript,
    subagents,
    context,
    waiting,
    risk,
    health,
    observer,
    assumptions,
    tasks,
    freshStart,
    activity,
    setActive(next) {
      active = next;
      if (active && dirty) push();
    },
    current: () => slices,
    renders: () => renders,
    dispose: unsubscribe,
  };
}

function initialSlices(sessionId: string): Slices {
  return {
    info: initialSessionInfo(sessionId),
    transcript: initialTranscript(sessionId),
    subagents: initialSubagents(sessionId),
    context: initialContext(sessionId),
    waiting: initialWaiting(),
    risk: initialRisk(),
    health: initialHealth(sessionId),
    observer: initialObserver(sessionId),
    assumptions: initialAssumptions(sessionId),
    tasks: initialTasks(sessionId),
    freshStart: initialFreshStart(sessionId),
    activity: initialActivity(),
  };
}

function foldWith(start: Slices, events: readonly RigEvent[], detectors: RiskConfig): Slices {
  let s = start;
  for (const event of events) {
    s = {
      info: reduceSessionInfo(s.info, event),
      transcript: reduceTranscript(s.transcript, event),
      subagents: reduceSubagents(s.subagents, event),
      context: reduceContext(s.context, event),
      waiting: reduceWaiting(s.waiting, event),
      risk: reduceRisk(s.risk, event, detectors),
      health: reduceHealth(s.health, event, detectors),
      observer: reduceObserver(s.observer, event),
      assumptions: reduceAssumptions(s.assumptions, event),
      tasks: reduceTasks(s.tasks, event),
      freshStart: reduceFreshStart(s.freshStart, event),
      activity: reduceActivity(s.activity, event),
    };
  }
  return s;
}
