import { describe, expect, test } from "bun:test";
import type { ConfigOption } from "../../../src/state/events.ts";
import {
  currentChoiceName,
  effortLabel,
  initialSessionInfo,
  reduceSessionInfo,
} from "../../../src/state/session-info.ts";
import { stamp } from "../../support/events.ts";
import { translateFixture } from "../../support/fixtures.ts";

const model: ConfigOption = {
  id: "model",
  name: "Model",
  currentValue: "opus",
  options: [
    { value: "opus", name: "Opus" },
    { value: "sonnet", name: "Sonnet" },
  ],
};

describe("session info reducer", () => {
  test("takes mode and config from session_ready, then later updates", () => {
    const state = stamp([
      { type: "session_ready", sessionId: "m", modeId: "default", configOptions: [model] },
      { type: "mode", sessionId: "m", modeId: "plan" },
      {
        type: "config_options",
        sessionId: "m",
        configOptions: [{ ...model, currentValue: "sonnet" }],
      },
      { type: "session_info", sessionId: "m", title: "Refactor auth" },
    ]).reduce(reduceSessionInfo, initialSessionInfo("m"));
    expect(state.modeId).toBe("plan");
    expect(state.title).toBe("Refactor auth");
    expect(currentChoiceName(state.configOptions, "model")).toBe("Sonnet");
  });

  test("busy from the user's prompt until the turn ends or fails", () => {
    const steps = stamp([
      { type: "user_prompt", sessionId: "m", text: "hi" },
      { type: "turn_end", sessionId: "m", stopReason: "end_turn" },
      { type: "user_prompt", sessionId: "m", text: "again" },
      { type: "failure", sessionId: "m", kind: "turn_failed", message: "x", recovery: "none" },
    ]);
    const seen: boolean[] = [];
    steps.reduce((s, e) => {
      const next = reduceSessionInfo(s, e);
      seen.push(next.busy);
      return next;
    }, initialSessionInfo("m"));
    expect(seen).toEqual([true, false, true, false]);
  });

  test("ignores other sessions (subagents carry their own config)", () => {
    const before = initialSessionInfo("m");
    const [e] = stamp([{ type: "mode", sessionId: "child", modeId: "plan" }]);
    expect(reduceSessionInfo(before, e as never)).toBe(before);
  });

  test("a recorded turn ends idle with the model known", () => {
    const events = translateFixture("normal-turn");
    const sid = events.find((e) => e.type === "session_ready")?.sessionId ?? "";
    const state = stamp([
      ...events.slice(0, 1),
      { type: "user_prompt", sessionId: sid, text: "go" },
      ...events.slice(1),
    ]).reduce(reduceSessionInfo, initialSessionInfo(sid));
    expect(state.busy).toBe(false);
    expect(currentChoiceName(state.configOptions, "model")).toBeString();
  });

  test("keeps the latest available commands for autocomplete", () => {
    const state = stamp([
      { type: "commands", sessionId: "m", commands: [{ name: "old", description: "" }] },
      { type: "commands", sessionId: "m", commands: [{ name: "compact", description: "Compact" }] },
    ]).reduce(reduceSessionInfo, initialSessionInfo("m"));
    expect(state.commands).toEqual([{ name: "compact", description: "Compact" }]);
  });

  test("stores the presented command names", () => {
    const state = stamp([
      {
        type: "commands",
        sessionId: "m",
        commands: [{ name: "rig-skills:do", description: "Plan" }],
      },
    ]).reduce(reduceSessionInfo, initialSessionInfo("m"));
    expect(state.commands).toEqual([{ name: "do", description: "Plan" }]);
  });

  test("effortLabel is the current effort in lowercase, and nothing at default or without one", () => {
    const effort = (currentValue: string): ConfigOption => ({
      id: "effort",
      name: "Effort",
      currentValue,
      options: [
        { value: "default", name: "Default" },
        { value: "xhigh", name: "Xhigh" },
      ],
    });
    expect(effortLabel([model, effort("xhigh")])).toBe("xhigh");
    expect(effortLabel([model, effort("High")])).toBe("high");
    expect(effortLabel([model, effort("default")])).toBeUndefined();
    expect(effortLabel([model])).toBeUndefined();
  });

  test("currentChoiceName is undefined for an unknown option", () => {
    expect(currentChoiceName([model], "effort")).toBeUndefined();
  });
});
