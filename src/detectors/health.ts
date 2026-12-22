/**
 * Session health: pure and synchronous over a tab's events. The reducer keeps the
 * counts; `healthMetrics` and `healthSignals` read them against a clock, so time-based rules need
 * no timers. The defaults are configurable on disk.
 */
import type { RigEvent } from "../state/events.ts";
import { elapsed } from "../text/format.ts";
import { displayPath, type RiskConfig } from "./risk.ts";
import { splitCommands } from "./shell.ts";
import { commandOf, mergeFacts, type ToolFacts, writesOf } from "./tools.ts";

export interface HealthThresholds {
  /** Edits to one file within a turn. */
  sameFileEdits: number;
  /** Consecutive failed runs of the same command. */
  failingCommand: number;
  /** Consecutive failed runs of the same test command. */
  failingTest: number;
  /** Tool calls in one turn (a turn starts at the user's message). */
  toolCalls: number;
  turnMs: number;
}

export const DEFAULT_THRESHOLDS: HealthThresholds = {
  sameFileEdits: 4,
  failingCommand: 3,
  failingTest: 3,
  toolCalls: 40,
  turnMs: 15 * 60_000,
};

interface Anchor {
  sessionId: string;
  toolCallId: string;
}

interface Turn {
  startedAt: number;
  endedAt?: number;
  /** toolCallIds seen this turn. */
  calls: Record<string, true>;
  /** Path -> the tool calls that wrote it. */
  edits: Record<string, { count: number; last: Anchor; by: Record<string, true> }>;
  failedCommands: number;
  failedTests: number;
}

interface Streak {
  count: number;
  test: boolean;
  last: Anchor;
}

export interface HealthState {
  /** The tab's main session: only its prompts and turn ends shape turns. */
  sessionId: string;
  turn?: Turn;
  lastUserAt?: number;
  /** Normalised command -> consecutive failed runs, across turns. */
  streaks: Record<string, Streak>;
  tools: Record<string, ToolFacts>;
  /** toolCallIds whose result has been counted. */
  finished: Record<string, true>;
}

export function initialHealth(sessionId: string): HealthState {
  return { sessionId, streaks: {}, tools: {}, finished: {} };
}

export function reduceHealth(state: HealthState, event: RigEvent, config: RiskConfig): HealthState {
  switch (event.type) {
    case "session_reset":
      return event.sessionId === state.sessionId ? initialHealth(state.sessionId) : state;
    case "user_prompt":
      if (event.sessionId !== state.sessionId) return state;
      return {
        ...state,
        lastUserAt: event.at,
        turn: { startedAt: event.at, calls: {}, edits: {}, failedCommands: 0, failedTests: 0 },
      };
    case "turn_end":
    case "failure":
      if (event.type === "failure" && event.turnGoesOn) return state;
      if (event.sessionId !== state.sessionId || !state.turn || state.turn.endedAt !== undefined) {
        return state;
      }
      return { ...state, turn: { ...state.turn, endedAt: event.at } };
    case "tool_call":
    case "tool_call_update":
      return state.turn ? toolEvent(state, state.turn, event, config) : state;
    default:
      return state;
  }
}

function toolEvent(
  state: HealthState,
  current: Turn,
  event: Extract<RigEvent, { type: "tool_call" | "tool_call_update" }>,
  config: RiskConfig,
): HealthState {
  const id = event.toolCallId;
  const anchor = { sessionId: event.sessionId, toolCallId: id };
  const facts = mergeFacts(state.tools[id], event);
  const turn: Turn = {
    ...current,
    calls: { ...current.calls, [id]: true },
    edits: { ...current.edits },
  };

  for (const write of writesOf(facts)) {
    const path = displayPath(write.path, config);
    const known = turn.edits[path];
    if (known?.by[id]) continue;
    turn.edits[path] = {
      count: (known?.count ?? 0) + 1,
      last: anchor,
      by: { ...known?.by, [id]: true },
    };
  }

  let { streaks, finished } = state;
  const command = commandOf(facts);
  const done = event.status === "completed" || event.status === "failed";
  if (command !== undefined && done && !finished[id]) {
    finished = { ...finished, [id]: true };
    const key = command.trim().replace(/\s+/g, " ");
    const test = isTestCommand(key);
    const { [key]: previous, ...others } = streaks;
    if (event.status === "failed") {
      if (test) turn.failedTests++;
      else turn.failedCommands++;
      streaks = { ...others, [key]: { count: (previous?.count ?? 0) + 1, test, last: anchor } };
    } else {
      streaks = others;
    }
  }

  return { ...state, turn, tools: { ...state.tools, [id]: facts }, streaks, finished };
}

const RUNNERS = new Set(["bun", "npm", "pnpm", "yarn"]);
const TEST_TOOLS = new Set(["vitest", "jest", "pytest"]);
const LAUNCHERS = new Set(["npx", "bunx", "pnpx"]);

/** bun/npm/pnpm/yarn test, vitest, jest, pytest, cargo test, go test (no test-name parsing). */
export function isTestCommand(command: string): boolean {
  return splitCommands(command).some(({ words }) => {
    const [head, a, b] = words.map((w) => w.bare);
    if (head === undefined) return false;
    if (TEST_TOOLS.has(head)) return true;
    if (LAUNCHERS.has(head)) return a !== undefined && TEST_TOOLS.has(a);
    if (RUNNERS.has(head)) {
      const script = a === "run" ? b : a;
      return script !== undefined && (/^test(:|$)/.test(script) || (head === "npm" && a === "t"));
    }
    if (head === "cargo" || head === "go") return a === "test";
    if (/^python3?$/.test(head)) return a === "-m" && b === "pytest";
    if (head === "uv") return a === "run" && b !== undefined && TEST_TOOLS.has(b);
    return false;
  });
}

export interface HealthMetrics {
  running: boolean;
  turnMs: number;
  toolCalls: number;
  maxEdits?: { path: string; count: number };
  failedCommands: number;
  failedTests: number;
  sinceUserMs: number;
}

/** The latest turn's numbers; undefined before the user's first message. */
export function healthMetrics(state: HealthState, now: number): HealthMetrics | undefined {
  const turn = state.turn;
  if (!turn) return undefined;
  const metrics: HealthMetrics = {
    running: turn.endedAt === undefined,
    turnMs: (turn.endedAt ?? now) - turn.startedAt,
    toolCalls: Object.keys(turn.calls).length,
    failedCommands: turn.failedCommands,
    failedTests: turn.failedTests,
    sinceUserMs: now - (state.lastUserAt ?? turn.startedAt),
  };
  let max: HealthMetrics["maxEdits"];
  for (const [path, e] of Object.entries(turn.edits)) {
    if (!max || e.count > max.count) max = { path, count: e.count };
  }
  if (max) metrics.maxEdits = max;
  return metrics;
}

export type HealthSignalKind =
  "same_file" | "failing_command" | "failing_test" | "tool_calls" | "long_turn";

export interface HealthSignal {
  kind: HealthSignalKind;
  label: string;
  /** The transcript row behind it, when there is one. */
  sessionId?: string;
  toolCallId?: string;
}

/** Thrash signals active now, in rule order. */
export function healthSignals(
  state: HealthState,
  now: number,
  thresholds: HealthThresholds = DEFAULT_THRESHOLDS,
): HealthSignal[] {
  const turn = state.turn;
  if (!turn) return [];
  const signals: HealthSignal[] = [];
  for (const [path, e] of Object.entries(turn.edits)) {
    if (e.count >= thresholds.sameFileEdits) {
      signals.push({ kind: "same_file", label: `edited ${e.count}× ${path}`, ...e.last });
    }
  }
  for (const [command, s] of Object.entries(state.streaks)) {
    if (s.count < (s.test ? thresholds.failingTest : thresholds.failingCommand)) continue;
    signals.push({
      kind: s.test ? "failing_test" : "failing_command",
      label: `${s.test ? "tests failed" : "failed"} ${s.count}× in a row: ${command}`,
      ...s.last,
    });
  }
  const calls = Object.keys(turn.calls).length;
  if (calls >= thresholds.toolCalls) {
    signals.push({ kind: "tool_calls", label: `${calls} tool calls, no message from you` });
  }
  const turnMs = now - turn.startedAt;
  if (turn.endedAt === undefined && turnMs >= thresholds.turnMs) {
    signals.push({ kind: "long_turn", label: `turn running ${elapsed(turnMs)}` });
  }
  return signals;
}
