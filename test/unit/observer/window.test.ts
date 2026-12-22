import { describe, expect, test } from "bun:test";
import { buildWindow } from "../../../src/observer/window.ts";
import type { RigEventBody } from "../../../src/state/events.ts";
import { stamp } from "../../support/events.ts";

const S = "main";
const build = (bodies: RigEventBody[], opts = {}) => buildWindow(stamp(bodies), S, opts);
const agent = (messageId: string, text: string, sessionId = S): RigEventBody => ({
  type: "message_chunk",
  sessionId,
  role: "agent",
  messageId,
  text,
});

describe("observer window", () => {
  test("a message taken back is not the prompt", () => {
    const w = build([
      { type: "user_prompt", sessionId: S, text: "fix the login bug" },
      { type: "user_prompt", sessionId: S, text: "never mind" },
      { type: "prompt_withdrawn", sessionId: S, key: "e2" },
    ]);
    expect(JSON.stringify(w)).toContain("fix the login bug");
    expect(JSON.stringify(w)).not.toContain("never mind");
  });

  test("merges chunks and tool updates into one line each, tagged with ACP ids", () => {
    const w = build([
      { type: "user_prompt", sessionId: S, text: "fix the login bug" },
      agent("msg_1", "Looking at "),
      agent("msg_1", "auth."),
      {
        type: "tool_call",
        sessionId: S,
        toolCallId: "toolu_1",
        title: "Bash",
        toolName: "Bash",
        status: "pending",
        rawInput: { command: "bun test auth" },
      },
      {
        type: "tool_call_update",
        sessionId: S,
        toolCallId: "toolu_1",
        status: "failed",
        content: [{ type: "text", text: "1 fail\nexpected 200" }],
      },
    ]);
    expect(w.prompt).toBe("fix the login bug");
    expect(w.lines).toEqual([
      "[msg_1] agent: Looking at auth.",
      "[toolu_1] tool Bash (failed): $ bun test auth → 1 fail expected 200",
    ]);
    expect([...w.ids]).toEqual(["msg_1", "toolu_1"]);
  });

  test("subagents: state line, their own messages and tools marked with the child id", () => {
    const w = build([
      {
        type: "subagent",
        sessionId: S,
        childSessionId: "c1",
        agentType: "Explore",
        title: "find auth",
        state: "running",
      },
      agent("msg_c", "reading src", "c1"),
      {
        type: "tool_call",
        sessionId: "c1",
        toolCallId: "toolu_c",
        title: "Read src/a.ts",
        status: "completed",
      },
      {
        type: "subagent",
        sessionId: S,
        childSessionId: "c1",
        state: "idle",
        stopReason: "end_turn",
      },
    ]);
    expect(w.lines).toEqual([
      '[c1] subagent Explore "find auth": done',
      "[msg_c] (in c1) agent: reading src",
      "[toolu_c] (in c1) tool Read src/a.ts (completed)",
    ]);
    expect(w.children).toEqual(["c1"]);
  });

  test("thoughts are included; the latest user text is the prompt, replayed user chunks too", () => {
    const w = build([
      {
        type: "message_chunk",
        sessionId: S,
        role: "user",
        messageId: "u1",
        text: "rename foo to bar",
      },
      {
        type: "message_chunk",
        sessionId: S,
        role: "thought",
        messageId: "t1",
        text: "simple rename",
      },
    ]);
    expect(w.prompt).toBe("rename foo to bar");
    expect(w.lines).toEqual(["[t1] thinking: simple rename"]);
  });

  test("escapes and control characters are stripped; long lines are capped", () => {
    const w = build(
      [agent("msg_1", `\u001b[31mred\u001b[0m \u001b]0;title\u0007${"x".repeat(50)}`)],
      {
        lineChars: 30,
      },
    );
    expect(w.lines).toEqual(["[msg_1] agent: red xxxxxxxxxx…"]);
  });

  test("keeps the newest items within the item and character budgets", () => {
    const bodies = Array.from({ length: 10 }, (_, i) => agent(`msg_${i}`, `m${i}`));
    expect(build(bodies, { maxItems: 3 }).lines).toEqual([
      "[msg_7] agent: m7",
      "[msg_8] agent: m8",
      "[msg_9] agent: m9",
    ]);
    expect(build(bodies, { maxChars: 40 }).lines).toEqual([
      "[msg_8] agent: m8",
      "[msg_9] agent: m9",
    ]);
  });

  test("ids are only those of the kept lines", () => {
    const bodies = Array.from({ length: 5 }, (_, i) => agent(`msg_${i}`, "x"));
    expect([...build(bodies, { maxItems: 2 }).ids]).toEqual(["msg_3", "msg_4"]);
  });

  test("the agent's own Assumption: lines are left out (Rig records them already)", () => {
    const w = build([
      agent("msg_1", "Fixing it.\nAssumption: tests use bun\n- **Assumption:** UTC\nDone."),
    ]);
    expect(w.lines).toEqual(["[msg_1] agent: Fixing it. Done."]);
  });

  test("collects the paths the tools touched, for the routing veto", () => {
    const w = build([
      { type: "tool_call", sessionId: S, toolCallId: "t1", title: "Edit src/auth/session.ts" },
      {
        type: "tool_call",
        sessionId: S,
        toolCallId: "t2",
        title: "Bash",
        rawInput: { command: "cat db/migrations/1.sql | wc" },
      },
    ]);
    expect(w.paths).toEqual(["src/auth/session.ts", "db/migrations/1.sql"]);
  });

  test("events after a session_reset start a new window", () => {
    const w = build([
      agent("msg_old", "old"),
      { type: "session_reset", sessionId: S, reason: "restart" },
    ]);
    expect(w.lines).toEqual([]);
  });

  test("Rig's own events and other sessions' observer output never enter the window", () => {
    const w = build([
      { type: "notice", message: "config warning" },
      { type: "observer_status", model: "m", status: "online" },
    ]);
    expect(w.lines).toEqual([]);
  });
});
