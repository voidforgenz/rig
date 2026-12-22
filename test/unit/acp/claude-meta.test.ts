import { describe, expect, test } from "bun:test";
import {
  sessionRequestMeta,
  translateConfigOptionsResponse,
  translateElicitation,
  translateExtNotification,
  translatePermissionRequest,
  translatePromptResult,
  translateSessionList,
  translateSessionSetup,
  translateSessionUpdate,
} from "../../../src/acp/claude-meta.ts";
import { loadFixture } from "../../support/fixtures.ts";

describe("sessionRequestMeta", () => {
  test("no plugin dirs: only the system prompt append", () => {
    const bare = {
      _meta: {
        systemPrompt: { append: "hi" },
        claudeCode: { emitRawSDKMessages: [{ type: "user", origin: "human" }] },
      },
    };
    expect(sessionRequestMeta("hi")).toEqual(bare);
    expect(sessionRequestMeta("hi", [])).toEqual(bare);
  });

  test("plugin dirs go to Claude Code as local plugins", () => {
    expect(sessionRequestMeta("hi", ["/a/rig-skills", "/b"])).toEqual({
      _meta: {
        systemPrompt: { append: "hi" },
        claudeCode: {
          emitRawSDKMessages: [{ type: "user", origin: "human" }],
          options: {
            plugins: [
              { type: "local", path: "/a/rig-skills" },
              { type: "local", path: "/b" },
            ],
          },
        },
      },
    });
  });
});

describe("translateSessionList", () => {
  test("the recorded list becomes summaries, newest first", () => {
    const raw = loadFixture("session-list").find((r) => r.kind === "list")?.data;
    const list = translateSessionList(raw);
    expect(list).toHaveLength(5);
    expect(list[0]).toEqual({
      sessionId: "65370731-199b-45c8-892b-822e09a5d63a",
      title: "Reply with the word ok.",
      updatedAt: "2026-11-02T04:16:27.873Z",
    });
  });

  test("sorts by updatedAt and tolerates missing titles", () => {
    const list = translateSessionList({
      sessions: [
        { sessionId: "a", cwd: "/r", updatedAt: "2026-01-01T00:00:00Z" },
        { sessionId: "b", cwd: "/r", title: null, updatedAt: "2026-02-01T00:00:00Z" },
      ],
    });
    expect(list.map((s) => s.sessionId)).toEqual(["b", "a"]);
    expect(list[0]?.title).toBeUndefined();
  });

  test("a malformed list is empty", () => {
    expect(translateSessionList({ nope: true })).toEqual([]);
  });
});

const S = "sess-1";
const update = (u: Record<string, unknown>) => ({ sessionId: S, update: u });

describe("translateSessionUpdate", () => {
  test("agent chunk carries message id and parent link", () => {
    expect(
      translateSessionUpdate(
        update({
          sessionUpdate: "agent_message_chunk",
          messageId: "msg_1",
          content: { type: "text", text: "hi" },
          _meta: { claudeCode: { parentToolUseId: "toolu_p" } },
        }),
      ),
    ).toEqual([
      {
        type: "message_chunk",
        sessionId: S,
        role: "agent",
        messageId: "msg_1",
        text: "hi",
        parentToolUseId: "toolu_p",
      },
    ]);
  });

  test("a replayed user image becomes an image chunk with its bytes", () => {
    const [e] = translateSessionUpdate(
      update({
        sessionUpdate: "user_message_chunk",
        messageId: "m1",
        content: { type: "image", data: "AAAA", mimeType: "image/png" },
      }),
    );
    expect(e).toEqual({
      type: "image_chunk",
      sessionId: S,
      messageId: "m1",
      mimeType: "image/png",
      data: "AAAA",
    });
  });

  test("a user image with no data is unrecognised", () => {
    const [e] = translateSessionUpdate(
      update({
        sessionUpdate: "user_message_chunk",
        content: { type: "image", data: "", mimeType: "" },
      }),
    );
    expect(e).toMatchObject({ type: "unrecognised", source: "session/update:user_message_chunk" });
  });

  test("non-text chunk is unrecognised, not dropped", () => {
    const [e] = translateSessionUpdate(
      update({ sessionUpdate: "agent_message_chunk", content: { type: "image", data: "x" } }),
    );
    expect(e).toMatchObject({
      type: "unrecognised",
      sessionId: S,
      source: "session/update:agent_message_chunk",
    });
  });

  test("tool call maps content kinds and prefers the _meta tool name", () => {
    const [e] = translateSessionUpdate(
      update({
        sessionUpdate: "tool_call",
        toolCallId: "t1",
        title: "Edit a.ts",
        name: "ignored",
        kind: "edit",
        status: "pending",
        rawInput: { file: "a.ts" },
        content: [
          { type: "content", content: { type: "text", text: "note" } },
          { type: "diff", path: "/repo/a.ts", oldText: null, newText: "x" },
          { type: "terminal", terminalId: "term-1" },
          { type: "content", content: { type: "image", data: ".." } },
        ],
        _meta: { claudeCode: { toolName: "Edit" } },
      }),
    );
    expect(e).toEqual({
      type: "tool_call",
      sessionId: S,
      toolCallId: "t1",
      title: "Edit a.ts",
      toolName: "Edit",
      kind: "edit",
      status: "pending",
      rawInput: { file: "a.ts" },
      content: [
        { type: "text", text: "note" },
        { type: "diff", path: "/repo/a.ts", oldText: null, newText: "x" },
        { type: "other", summary: "terminal term-1" },
        { type: "other", summary: "image" },
      ],
    });
  });

  test("tool call update keeps only the fields present", () => {
    expect(
      translateSessionUpdate(
        update({
          sessionUpdate: "tool_call_update",
          toolCallId: "t1",
          status: "completed",
          title: null,
        }),
      ),
    ).toEqual([{ type: "tool_call_update", sessionId: S, toolCallId: "t1", status: "completed" }]);
  });

  test("compact tool output also yields a compaction event", () => {
    const events = translateSessionUpdate(
      update({
        sessionUpdate: "tool_call_update",
        toolCallId: "c1",
        rawOutput: { trigger: "auto", preTokens: 900, postTokens: 100 },
        _meta: { claudeCode: { toolName: "compact" } },
      }),
    );
    expect(events.map((e) => e.type)).toEqual(["tool_call_update", "compaction"]);
    expect(events[1]).toEqual({
      type: "compaction",
      sessionId: S,
      toolCallId: "c1",
      trigger: "auto",
      preTokens: 900,
      postTokens: 100,
    });
  });

  test("usage without cost or model", () => {
    expect(
      translateSessionUpdate(update({ sessionUpdate: "usage_update", used: 5, size: 10 })),
    ).toEqual([{ type: "usage", sessionId: S, used: 5, size: 10 }]);
  });

  describe("rate-limit meta", () => {
    const usage = (meta: unknown) =>
      translateSessionUpdate(
        update({ sessionUpdate: "usage_update", used: 5, size: 10, _meta: meta }),
      );

    test("a five_hour update yields usage then rate_limit, fraction -> percent, seconds -> ms", () => {
      const events = usage({
        "_claude/model": "opus",
        "_claude/rateLimit": {
          status: "allowed_warning",
          rateLimitType: "five_hour",
          utilization: 0.82,
          resetsAt: 1_800_000_000,
        },
      });
      expect(events).toEqual([
        { type: "usage", sessionId: S, used: 5, size: 10, model: "opus" },
        {
          type: "rate_limit",
          sessionId: S,
          window: "five_hour",
          percent: 82,
          resetsAt: 1_800_000_000_000,
          status: "allowed_warning",
        },
      ]);
    });

    test("percent values and ms timestamps pass through", () => {
      const events = usage({
        "_claude/rateLimit": {
          status: "allowed",
          rateLimitType: "seven_day",
          utilization: 45,
          resetsAt: 1_800_000_000_000,
        },
      });
      expect(events[1]).toEqual({
        type: "rate_limit",
        sessionId: S,
        window: "seven_day",
        percent: 45,
        resetsAt: 1_800_000_000_000,
        status: "allowed",
      });
    });

    test("utilization: a fraction is x100, integers (0, 1, 37) are already percent", () => {
      const percent = (utilization: number) =>
        (
          usage({ "_claude/rateLimit": { status: "allowed", utilization } })[1] as {
            percent: number;
          }
        ).percent;
      expect(percent(0.42)).toBe(42);
      expect(percent(1)).toBe(1);
      expect(percent(0)).toBe(0);
      expect(percent(37)).toBe(37);
    });

    test("an unknown status string keeps the reading, as allowed", () => {
      expect(
        usage({
          "_claude/rateLimit": { status: "queued", rateLimitType: "five_hour", utilization: 40 },
        })[1],
      ).toEqual({
        type: "rate_limit",
        sessionId: S,
        window: "five_hour",
        percent: 40,
        status: "allowed",
      });
    });

    test("an update without the meta yields only usage", () => {
      expect(usage({ "_claude/model": "opus" })).toHaveLength(1);
    });

    test("an unknown rateLimitType maps to other, missing numbers stay absent", () => {
      expect(
        usage({ "_claude/rateLimit": { status: "rejected", rateLimitType: "overage" } })[1],
      ).toEqual({ type: "rate_limit", sessionId: S, window: "other", status: "rejected" });
    });

    test("malformed rate-limit meta is dropped without breaking usage", () => {
      const events = usage({ "_claude/rateLimit": { status: 7, utilization: "high" } });
      expect(events.map((e) => e.type)).toEqual(["usage"]);
    });
  });

  test("commands keep the input hint", () => {
    expect(
      translateSessionUpdate(
        update({
          sessionUpdate: "available_commands_update",
          availableCommands: [
            { name: "do", description: "Run a task", input: { hint: "<task>" } },
            { name: "clear", description: "Clear", input: null },
          ],
        }),
      ),
    ).toEqual([
      {
        type: "commands",
        sessionId: S,
        commands: [
          { name: "do", description: "Run a task", hint: "<task>" },
          { name: "clear", description: "Clear" },
        ],
      },
    ]);
  });

  test("session info, mode, config options", () => {
    expect(
      translateSessionUpdate(update({ sessionUpdate: "session_info_update", title: "T" })),
    ).toEqual([{ type: "session_info", sessionId: S, title: "T" }]);
    expect(
      translateSessionUpdate(
        update({ sessionUpdate: "current_mode_update", currentModeId: "plan" }),
      ),
    ).toEqual([{ type: "mode", sessionId: S, modeId: "plan" }]);
    expect(
      translateSessionUpdate(
        update({
          sessionUpdate: "config_option_update",
          configOptions: [
            {
              id: "effort",
              name: "Effort",
              type: "select",
              currentValue: "high",
              options: [{ value: "high", name: "High", description: null }],
            },
          ],
        }),
      ),
    ).toEqual([
      {
        type: "config_options",
        sessionId: S,
        configOptions: [
          {
            id: "effort",
            name: "Effort",
            currentValue: "high",
            options: [{ value: "high", name: "High" }],
          },
        ],
      },
    ]);
  });

  test("plan updates become a plan event (shape from acp-agent.js planEntries; no fixture yet)", () => {
    expect(
      translateSessionUpdate({
        sessionId: S,
        update: {
          sessionUpdate: "plan",
          entries: [
            { content: "Read the code", status: "completed", priority: "medium" },
            { content: "Writing the fix", status: "in_progress", priority: "medium" },
            { content: "Run the tests", status: "pending", priority: "medium" },
          ],
        },
      }),
    ).toEqual([
      {
        type: "plan",
        sessionId: S,
        entries: [
          { content: "Read the code", status: "completed" },
          { content: "Writing the fix", status: "in_progress" },
          { content: "Run the tests", status: "pending" },
        ],
      },
    ]);
  });

  test("a plan entry with an unknown status is visible as unrecognised", () => {
    const [event] = translateSessionUpdate({
      sessionId: S,
      update: { sessionUpdate: "plan", entries: [{ content: "x", status: "weird" }] },
    });
    expect(event?.type).toBe("unrecognised");
  });

  test("unknown update kind is visible as unrecognised", () => {
    const raw = update({ sessionUpdate: "brand_new_kind", entries: [] });
    expect(translateSessionUpdate(raw)).toEqual([
      {
        type: "unrecognised",
        sessionId: S,
        source: "session/update:brand_new_kind",
        reason: "unknown update kind",
        raw,
      },
    ]);
  });

  test("known kind with a bad shape is unrecognised with a reason", () => {
    const [e] = translateSessionUpdate(update({ sessionUpdate: "usage_update", used: "lots" }));
    expect(e).toMatchObject({ type: "unrecognised", source: "session/update:usage_update" });
    expect((e as { reason: string }).reason).toContain("used");
  });

  test("not a session notification at all", () => {
    expect(translateSessionUpdate(null)).toMatchObject([
      { type: "unrecognised", source: "session/update" },
    ]);
  });
});

describe("other inbound traffic", () => {
  test("permission request", () => {
    expect(
      translatePermissionRequest({
        sessionId: S,
        toolCall: {
          toolCallId: "t9",
          title: "rm -rf build",
          kind: "execute",
          rawInput: { command: "rm -rf build" },
        },
        options: [{ optionId: "allow-once", name: "Yes", kind: "allow_once" }],
      }),
    ).toEqual([
      {
        type: "permission_request",
        sessionId: S,
        toolCallId: "t9",
        title: "rm -rf build",
        toolKind: "execute",
        rawInput: { command: "rm -rf build" },
        content: [],
        options: [{ optionId: "allow-once", name: "Yes", kind: "allow_once" }],
        isPlanApproval: false,
      },
    ]);
  });

  test("bad permission request is unrecognised", () => {
    expect(translatePermissionRequest({ sessionId: S })).toMatchObject([
      { type: "unrecognised", source: "session/request_permission" },
    ]);
  });

  test("elicitation with several questions uses per-question descriptions", () => {
    const [e] = translateElicitation({
      sessionId: S,
      toolCallId: "q1",
      mode: "form",
      message: "Two things",
      requestedSchema: {
        type: "object",
        properties: {
          question_1: {
            title: "B",
            description: "Second?",
            type: "string",
            oneOf: [{ const: "y", title: "Y" }],
          },
          question_0: { title: "A", type: "string", oneOf: [{ const: "x", title: "X" }] },
        },
      },
    });
    expect(e).toMatchObject({ type: "question", toolCallId: "q1" });
    const qs = (
      e as { questions: Array<{ fieldId: string; text: string; customFieldId?: string }> }
    ).questions;
    expect(qs.map((q) => [q.fieldId, q.text, q.customFieldId])).toEqual([
      ["question_0", "Two things", undefined],
      ["question_1", "Second?", undefined],
    ]);
  });

  test("elicitation that is not a question form is unrecognised", () => {
    expect(
      translateElicitation({ sessionId: S, mode: "url", message: "open", url: "https://x" }),
    ).toMatchObject([{ type: "unrecognised", source: "elicitation/create" }]);
    expect(
      translateElicitation({
        sessionId: S,
        toolCallId: "q2",
        mode: "form",
        message: "m",
        requestedSchema: { properties: {} },
      }),
    ).toMatchObject([{ type: "unrecognised", reason: "no question fields" }]);
  });

  test("prompt result", () => {
    expect(translatePromptResult(S, { stopReason: "max_tokens" })).toEqual([
      { type: "turn_end", sessionId: S, stopReason: "max_tokens" },
    ]);
    expect(translatePromptResult(S, {})).toMatchObject([
      { type: "unrecognised", source: "session/prompt" },
    ]);
  });

  test("session setup without modes", () => {
    expect(translateSessionSetup(S, { configOptions: [] })).toEqual([
      { type: "session_ready", sessionId: S, configOptions: [] },
    ]);
    expect(translateSessionSetup(S, 7)).toMatchObject([
      { type: "unrecognised", source: "session/setup" },
    ]);
  });

  test("set_config_option response", () => {
    expect(
      translateConfigOptionsResponse(S, {
        configOptions: [
          {
            id: "mode",
            name: "Mode",
            currentValue: "plan",
            options: [{ value: "plan", name: "Plan" }],
          },
        ],
      }),
    ).toEqual([
      {
        type: "config_options",
        sessionId: S,
        configOptions: [
          {
            id: "mode",
            name: "Mode",
            currentValue: "plan",
            options: [{ value: "plan", name: "Plan" }],
          },
        ],
      },
    ]);
    expect(translateConfigOptionsResponse(S, {})).toMatchObject([
      { type: "unrecognised", source: "session/set_config_option" },
    ]);
  });

  test("ext notifications", () => {
    expect(
      translateExtNotification("_auth/status_update", { authStatus: { kind: "none" } }),
    ).toEqual([{ type: "auth_status", kind: "none" }]);
    expect(translateExtNotification("_other/thing", {})).toMatchObject([
      { type: "unrecognised", source: "_other/thing", reason: "unknown notification" },
    ]);
  });

  test("the ACP auth/status_update (adapter 0.116) repeats _auth/status_update and is dropped", () => {
    expect(
      translateExtNotification("auth/status_update", {
        state: "authenticated",
        accounts: [{ label: "Claude Pro", active: true }],
      }),
    ).toEqual([]);
  });

  test("update kinds new in adapter 0.116 stay visible as unrecognised, never a throw", () => {
    for (const kind of [
      "cursor_update",
      "plan_removed",
      "prompt_suggestions_update",
      "replay_complete",
      "_subagent_status",
    ]) {
      expect(
        translateSessionUpdate({ sessionId: S, update: { sessionUpdate: kind, extra: 1 } }),
      ).toMatchObject([{ type: "unrecognised", source: `session/update:${kind}` }]);
    }
  });
});

describe("prompts sent back as Claude Code reads them", () => {
  const read = (message: object) =>
    translateExtNotification("_claude/sdkMessage", { sessionId: "s", message });
  const human = { type: "user", parent_tool_use_id: null, origin: { kind: "human" } };
  const text = (value: string) => ({ type: "text", text: value });

  test("become prompt_read with the prompt's text; images are left out", () => {
    const image = { type: "image", source: { type: "base64", data: "AAAA" } };
    expect(read({ ...human, message: { content: [image, text("look")] } })).toEqual([
      { type: "prompt_read", sessionId: "s", text: "look" },
    ]);
    expect(read({ ...human, message: { content: "plain" } })).toEqual([
      { type: "prompt_read", sessionId: "s", text: "plain" },
    ]);
  });

  test("a subagent's prompt, or one no person wrote, is dropped", () => {
    const message = { content: [text("x")] };
    expect(read({ ...human, parent_tool_use_id: "t1", message })).toEqual([]);
    expect(read({ ...human, origin: { kind: "task-notification" }, message })).toEqual([]);
    expect(read({ type: "command_lifecycle" })).toEqual([]);
  });

  test("a prompt in a shape Rig doesn't know shows as unrecognised", () => {
    expect(read({ ...human, message: { content: 5 } })).toMatchObject([
      { type: "unrecognised", source: "_claude/sdkMessage" },
    ]);
  });
});
