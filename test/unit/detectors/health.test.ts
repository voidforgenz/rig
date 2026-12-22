import { describe, expect, test } from "bun:test";
import {
  DEFAULT_THRESHOLDS,
  type HealthState,
  healthMetrics,
  healthSignals,
  initialHealth,
  isTestCommand,
  reduceHealth,
} from "../../../src/detectors/health.ts";
import type { RiskConfig } from "../../../src/detectors/risk.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { stamp } from "../../support/events.ts";

const CONFIG: RiskConfig = { cwd: "/repo", home: "/home/d" };
const MIN = 60_000;

function run(bodies: RigEventBody[], start: HealthState = initialHealth("m")) {
  return stamp(bodies).reduce((s, e) => reduceHealth(s, e, CONFIG), start);
}

const prompt = (text = "go"): RigEventBody => ({ type: "user_prompt", sessionId: "m", text });
const end: RigEventBody = { type: "turn_end", sessionId: "m", stopReason: "end_turn" };

const edit = (id: string, path: string, sessionId = "m"): RigEventBody => ({
  type: "tool_call",
  sessionId,
  toolCallId: id,
  toolName: "Edit",
  kind: "edit",
  rawInput: { file_path: path, old_string: "a", new_string: "b" },
});

/** A shell call and its result. */
const shell = (id: string, command: string, ok: boolean): RigEventBody[] => [
  {
    type: "tool_call",
    sessionId: "m",
    toolCallId: id,
    toolName: "Bash",
    kind: "execute",
    rawInput: { command },
  },
  {
    type: "tool_call_update",
    sessionId: "m",
    toolCallId: id,
    status: ok ? "completed" : "failed",
  },
];

describe("test commands", () => {
  test.each([
    "bun test",
    "bun test test/unit",
    "bun run test",
    "bun run test:e2e",
    "cd code && bun run test",
    "npm test",
    "npm t",
    "npm run test -- --watch=false",
    "pnpm test",
    "pnpm run test",
    "yarn test",
    "vitest run",
    "npx vitest",
    "bunx jest src",
    "jest",
    "pytest -x tests",
    "python -m pytest",
    "uv run pytest",
    "cargo test",
    "go test ./...",
  ])("%p is a test run", (command) => {
    expect(isTestCommand(command)).toBe(true);
  });
  test.each([
    "bun install",
    "bun run build",
    "npm run testing-library-setup",
    "echo test",
    "grep -rn test src",
    `git commit -m "bun test"`,
    "cat test.log",
    "cargo build",
    "go vet ./...",
    "ls test",
  ])("%p is not a test run", (command) => {
    expect(isTestCommand(command)).toBe(false);
  });
});

describe("health reducer and metrics", () => {
  test("nothing before the first message", () => {
    const state = run([edit("e1", "src/a.ts")]);
    expect(healthMetrics(state, 5000)).toBeUndefined();
    expect(healthSignals(state, 5000)).toEqual([]);
  });

  test("a turn counts tool calls, edits per file and failures", () => {
    const state = run([
      prompt(),
      edit("e1", "/repo/src/a.ts"),
      edit("e2", "src/a.ts"),
      { type: "tool_call_update", sessionId: "m", toolCallId: "e2", status: "completed" },
      edit("e3", "src/b.ts"),
      ...shell("s1", "bun run lint", false),
      ...shell("s2", "bun test", false),
      ...shell("s3", "ls", true),
    ]);
    // stamp: prompt at 1000, last event at 10_000
    expect(healthMetrics(state, 31_000)).toEqual({
      running: true,
      turnMs: 30_000,
      toolCalls: 6,
      maxEdits: { path: "src/a.ts", count: 2 },
      failedCommands: 1,
      failedTests: 1,
      sinceUserMs: 30_000,
    });
  });

  test("the turn's duration stops at turn end; a new message starts afresh", () => {
    let state = run([prompt(), edit("e1", "src/a.ts"), end]);
    expect(healthMetrics(state, 99_000)).toMatchObject({ running: false, turnMs: 2000 });
    state = run([prompt()], state);
    expect(healthMetrics(state, 99_000)).toMatchObject({ running: true, toolCalls: 0 });
    expect(healthMetrics(state, 99_000)?.maxEdits).toBeUndefined();
  });

  test("a failure row ends the turn", () => {
    const state = run([
      prompt(),
      {
        type: "failure",
        sessionId: "m",
        kind: "turn_failed",
        message: "x",
        recovery: "none",
      },
    ]);
    expect(healthMetrics(state, 50_000)).toMatchObject({ running: false, turnMs: 1000 });
  });

  test("a failure with another prompt open does not", () => {
    const state = run([
      prompt(),
      {
        type: "failure",
        sessionId: "m",
        kind: "turn_failed",
        message: "x",
        recovery: "none",
        turnGoesOn: true,
      },
    ]);
    expect(healthMetrics(state, 50_000)).toMatchObject({ running: true });
  });

  test("subagent tool calls count toward the tab's turn", () => {
    const state = run([prompt(), edit("c1", "src/a.ts", "child-1"), edit("c2", "src/a.ts")]);
    expect(healthMetrics(state, 5000)).toMatchObject({
      toolCalls: 2,
      maxEdits: { path: "src/a.ts", count: 2 },
    });
  });

  test("updates to the same tool call count once", () => {
    const state = run([
      prompt(),
      ...shell("s1", "bun test", false),
      { type: "tool_call_update", sessionId: "m", toolCallId: "s1", status: "failed" },
      edit("e1", "src/a.ts"),
      edit("e1", "src/a.ts"),
    ]);
    expect(healthMetrics(state, 5000)).toMatchObject({
      toolCalls: 2,
      failedTests: 1,
      maxEdits: { path: "src/a.ts", count: 1 },
    });
  });

  test("session reset clears everything", () => {
    const state = run([prompt(), { type: "session_reset", sessionId: "m", reason: "restart" }]);
    expect(healthMetrics(state, 5000)).toBeUndefined();
  });

  test("another session's user prompt is ignored", () => {
    const state = run([{ type: "user_prompt", sessionId: "other", text: "x" }]);
    expect(healthMetrics(state, 5000)).toBeUndefined();
  });
});

describe("health signals (defaults)", () => {
  test("the documented defaults", () => {
    expect(DEFAULT_THRESHOLDS).toEqual({
      sameFileEdits: 4,
      failingCommand: 3,
      failingTest: 3,
      toolCalls: 40,
      turnMs: 15 * MIN,
    });
  });

  test("same file edited 4 times flags; 3 does not", () => {
    const three = run([prompt(), ...["e1", "e2", "e3"].map((id) => edit(id, "src/a.ts"))]);
    expect(healthSignals(three, 5000)).toEqual([]);
    const four = run([edit("e4", "src/a.ts")], three);
    expect(healthSignals(four, 5000)).toEqual([
      {
        kind: "same_file",
        label: "edited 4× src/a.ts",
        sessionId: "m",
        toolCallId: "e4",
      },
    ]);
  });

  test("edits to the same file across turns do not add up", () => {
    const state = run([
      prompt(),
      edit("e1", "src/a.ts"),
      edit("e2", "src/a.ts"),
      end,
      prompt(),
      edit("e3", "src/a.ts"),
      edit("e4", "src/a.ts"),
    ]);
    expect(healthSignals(state, 5000)).toEqual([]);
  });

  test("the same command failing 3 runs in a row flags; a pass resets it", () => {
    const twice = run([
      prompt(),
      ...shell("s1", "bun run lint", false),
      ...shell("s2", "bun   run lint", false),
    ]);
    expect(healthSignals(twice, 5000)).toEqual([]);
    const thrice = run(shell("s3", "bun run lint", false), twice);
    expect(healthSignals(thrice, 5000)).toEqual([
      {
        kind: "failing_command",
        label: "failed 3× in a row: bun run lint",
        sessionId: "m",
        toolCallId: "s3",
      },
    ]);
    const passed = run(shell("s4", "bun run lint", true), thrice);
    expect(healthSignals(passed, 5000)).toEqual([]);
  });

  test("different failing commands do not add up", () => {
    const state = run([
      prompt(),
      ...shell("s1", "bun run lint", false),
      ...shell("s2", "bun run typecheck", false),
      ...shell("s3", "bun run build", false),
    ]);
    expect(healthSignals(state, 5000)).toEqual([]);
  });

  test("a test command failing across turns flags as a failing test", () => {
    const state = run([
      prompt(),
      ...shell("s1", "bun test", false),
      end,
      prompt(),
      ...shell("s2", "bun test", false),
      ...shell("s3", "bun test", false),
    ]);
    expect(healthSignals(state, 99_000)).toEqual([
      {
        kind: "failing_test",
        label: "tests failed 3× in a row: bun test",
        sessionId: "m",
        toolCallId: "s3",
      },
    ]);
  });

  test("40 tool calls in a turn flag; 39 do not", () => {
    const calls = (n: number, from = 0) =>
      Array.from(
        { length: n },
        (_, i): RigEventBody => ({
          type: "tool_call",
          sessionId: "m",
          toolCallId: `r${from + i}`,
          toolName: "Read",
          rawInput: { file_path: "src/a.ts" },
        }),
      );
    const state = run([prompt(), ...calls(39)]);
    expect(healthSignals(state, 5000)).toEqual([]);
    expect(healthSignals(run(calls(1, 39), state), 5000)).toEqual([
      { kind: "tool_calls", label: "40 tool calls, no message from you" },
    ]);
  });

  test("a turn running 15 minutes flags; an ended one does not", () => {
    const state = run([prompt()]);
    expect(healthSignals(state, 1000 + 15 * MIN - 1)).toEqual([]);
    expect(healthSignals(state, 1000 + 15 * MIN)).toEqual([
      { kind: "long_turn", label: "turn running 15m 00s" },
    ]);
    expect(healthSignals(run([end], state), 1000 + 20 * MIN)).toEqual([]);
  });

  test("thresholds are configurable", () => {
    const state = run([prompt(), edit("e1", "src/a.ts")]);
    expect(
      healthSignals(state, 5000, { ...DEFAULT_THRESHOLDS, sameFileEdits: 1 }).map((s) => s.kind),
    ).toEqual(["same_file"]);
  });
});
