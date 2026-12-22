/**
 * The translator: raw inbound adapter traffic -> RigEvent bodies.
 * This is the ONLY module allowed to read adapter `_meta` fields. Anything it cannot parse becomes
 * a visible `unrecognised` event instead of being dropped.
 */
import type { z } from "zod";
import type {
  CommandInfo,
  ConfigOption,
  Question,
  RateLimitEvent,
  RigEventBody,
  SessionSummary,
  ToolContent,
  ToolFields,
} from "../state/events.ts";
import {
  authStatusSchema,
  type claudeMetaSchema,
  compactOutputSchema,
  type configOptionSchema,
  elicitationSchema,
  permissionRequestSchema,
  promptContentSchema,
  promptResultSchema,
  questionFieldSchema,
  rateLimitSchema,
  rawMessageSchema,
  sessionListSchema,
  sessionNotificationSchema,
  sessionSetupSchema,
  type toolContentSchema,
  updateSchemas,
} from "./schemas.ts";

type ClaudeMeta = z.infer<typeof claudeMetaSchema>;

export function translateSessionUpdate(raw: unknown): RigEventBody[] {
  const note = sessionNotificationSchema.safeParse(raw);
  if (!note.success) return [unrecognised("session/update", reasonOf(note.error), raw)];

  const { sessionId, update } = note.data;
  const kind = update.sessionUpdate;
  const source = `session/update:${kind}`;
  const fail = (error: z.ZodError) => [unrecognised(source, reasonOf(error), raw, sessionId)];

  switch (kind) {
    case "agent_message_chunk":
    case "agent_thought_chunk":
    case "user_message_chunk": {
      const p = updateSchemas.chunk.safeParse(update);
      if (!p.success) return fail(p.error);
      const { content } = p.data;
      if (
        kind === "user_message_chunk" &&
        content.type === "image" &&
        content.data &&
        content.mimeType
      ) {
        return [
          clean({
            type: "image_chunk",
            sessionId,
            messageId: p.data.messageId ?? undefined,
            mimeType: content.mimeType,
            data: content.data,
          }),
        ];
      }
      if (content.type !== "text" || content.text === undefined) {
        return [unrecognised(source, `non-text content: ${p.data.content.type}`, raw, sessionId)];
      }
      const role =
        kind === "agent_message_chunk"
          ? "agent"
          : kind === "agent_thought_chunk"
            ? "thought"
            : "user";
      return [
        clean({
          type: "message_chunk",
          sessionId,
          role,
          messageId: p.data.messageId ?? undefined,
          text: content.text,
          parentToolUseId: parentOf(p.data._meta),
        }),
      ];
    }

    case "tool_call":
    case "tool_call_update": {
      const p = updateSchemas.toolCall.safeParse(update);
      if (!p.success) return fail(p.error);
      const d = p.data;
      const toolName = d._meta?.claudeCode?.toolName ?? d.name;
      const fields: ToolFields = {
        title: d.title,
        toolName,
        kind: d.kind,
        status: d.status ?? undefined,
        content: d.content ? d.content.map(toolContent) : undefined,
        rawInput: d.rawInput,
        rawOutput: d.rawOutput,
      };
      const events: RigEventBody[] = [
        clean({
          type: kind,
          sessionId,
          toolCallId: d.toolCallId,
          parentToolUseId: parentOf(d._meta),
          ...fields,
        }),
      ];
      if (toolName === "compact" && d.rawOutput !== undefined) {
        const out = compactOutputSchema.safeParse(d.rawOutput);
        if (out.success) {
          events.push(
            clean({ type: "compaction", sessionId, toolCallId: d.toolCallId, ...out.data }),
          );
        }
      }
      return events;
    }

    case "usage_update": {
      const p = updateSchemas.usage.safeParse(update);
      if (!p.success) return fail(p.error);
      const events: RigEventBody[] = [
        clean({
          type: "usage",
          sessionId,
          used: p.data.used,
          size: p.data.size,
          cost: p.data.cost ?? undefined,
          model: p.data._meta?.["_claude/model"],
        }),
      ];
      const limit = rateLimitEvent(sessionId, p.data._meta?.["_claude/rateLimit"]);
      if (limit) events.push(limit);
      return events;
    }

    case "available_commands_update": {
      const p = updateSchemas.commands.safeParse(update);
      if (!p.success) return fail(p.error);
      const commands = p.data.availableCommands.map(
        (c): CommandInfo =>
          clean({ name: c.name, description: c.description, hint: c.input?.hint }),
      );
      return [{ type: "commands", sessionId, commands }];
    }

    case "config_option_update": {
      const p = updateSchemas.configOptions.safeParse(update);
      if (!p.success) return fail(p.error);
      return [
        {
          type: "config_options",
          sessionId,
          configOptions: p.data.configOptions.map(configOption),
        },
      ];
    }

    case "current_mode_update": {
      const p = updateSchemas.mode.safeParse(update);
      if (!p.success) return fail(p.error);
      return [{ type: "mode", sessionId, modeId: p.data.currentModeId }];
    }

    case "session_info_update": {
      const p = updateSchemas.sessionInfo.safeParse(update);
      if (!p.success) return fail(p.error);
      return [clean({ type: "session_info", sessionId, ...p.data })];
    }

    case "subagent_update": {
      const p = updateSchemas.subagent.safeParse(update);
      if (!p.success) return fail(p.error);
      return [
        clean({
          type: "subagent",
          sessionId,
          childSessionId: p.data.sessionId,
          title: p.data.title,
          agentType: p.data.description,
          state: p.data.state.state,
          stopReason: p.data.state.stopReason,
        }),
      ];
    }

    case "plan": {
      const p = updateSchemas.plan.safeParse(update);
      if (!p.success) return fail(p.error);
      return [{ type: "plan", sessionId, entries: p.data.entries }];
    }

    case "session_message": {
      const p = updateSchemas.sessionMessage.safeParse(update);
      if (!p.success) return fail(p.error);
      const { content, ...ids } = p.data;
      return [{ type: "session_message", sessionId, ...ids, text: joinText(content) }];
    }

    default:
      return [unrecognised(source, "unknown update kind", raw, sessionId)];
  }
}

export function translatePermissionRequest(raw: unknown): RigEventBody[] {
  const p = permissionRequestSchema.safeParse(raw);
  if (!p.success)
    return [unrecognised("session/request_permission", reasonOf(p.error), raw, sessionIdOf(raw))];
  const { sessionId, toolCall, options } = p.data;
  return [
    clean({
      type: "permission_request",
      sessionId,
      toolCallId: toolCall.toolCallId,
      title: toolCall.title ?? toolCall.name ?? "Permission requested",
      toolName: toolCall._meta?.claudeCode?.toolName ?? toolCall.name,
      toolKind: toolCall.kind,
      rawInput: toolCall.rawInput,
      content: (toolCall.content ?? []).map(toolContent),
      options,
      isPlanApproval: toolCall.kind === "switch_mode",
    }),
  ];
}

export function translateElicitation(raw: unknown): RigEventBody[] {
  const source = "elicitation/create";
  const p = elicitationSchema.safeParse(raw);
  if (!p.success) return [unrecognised(source, reasonOf(p.error), raw, sessionIdOf(raw))];
  const { sessionId, toolCallId, message, requestedSchema } = p.data;
  const props = requestedSchema.properties;

  const fieldIds = Object.keys(props)
    .filter((k) => /^question_\d+$/.test(k))
    .sort((a, b) => Number(a.slice(9)) - Number(b.slice(9)));
  if (fieldIds.length === 0) return [unrecognised(source, "no question fields", raw, sessionId)];

  const questions: Question[] = [];
  for (const fieldId of fieldIds) {
    const f = questionFieldSchema.safeParse(props[fieldId]);
    if (!f.success)
      return [unrecognised(source, `${fieldId}: ${reasonOf(f.error)}`, raw, sessionId)];
    const multiSelect = f.data.type === "array";
    const choices = (multiSelect ? f.data.items?.anyOf : f.data.oneOf) ?? [];
    const customFieldId = `${fieldId}_custom`;
    questions.push(
      clean({
        fieldId,
        header: f.data.title ?? "",
        text: f.data.description ?? message,
        multiSelect,
        choices: choices.map((c) =>
          clean({ value: c.const, label: c.title, description: c.description }),
        ),
        customFieldId: customFieldId in props ? customFieldId : undefined,
      }),
    );
  }
  return [{ type: "question", sessionId, toolCallId, message, questions }];
}

export function translatePromptResult(sessionId: string, raw: unknown): RigEventBody[] {
  const p = promptResultSchema.safeParse(raw);
  if (!p.success) return [unrecognised("session/prompt", reasonOf(p.error), raw, sessionId)];
  return [{ type: "turn_end", sessionId, stopReason: p.data.stopReason }];
}

/**
 * `_meta` for `session/new` and `session/load`: the adapter appends `systemPrompt.append` to the
 * `claude_code` preset (claude-agent-acp 0.99.1, acp-agent.js createSession; still so in 0.116.0,
 * client-system-prompt.js sessionSystemPrompt). The advertised ACP
 * `systemPrompt` capability is override-only, so this extension is the append path.
 *
 * `pluginDirs` load as local Claude Code plugins: adapter 0.116.0 (dist/v1/acp-agent.js) spreads
 * `_meta.claudeCode.options` into the Agent SDK options, so `plugins: [{ type: "local", path }]`
 * reaches Claude Code and the skills show as `<plugin>:<name>`. No dirs, no `options`.
 *
 * `emitRawSDKMessages` (new-session-meta.d.ts, `SDKMessageFilter`) has the adapter send each of
 * the user's prompts back when Claude Code reads it, for the read receipts: `translateExtNotification`.
 */
export function sessionRequestMeta(
  append: string,
  pluginDirs: readonly string[] = [],
): { _meta: Record<string, unknown> } {
  const plugins = pluginDirs.map((path) => ({ type: "local", path }));
  const claudeCode = {
    emitRawSDKMessages: [{ type: "user", origin: "human" }],
    ...(plugins.length > 0 ? { options: { plugins } } : {}),
  };
  return { _meta: { systemPrompt: { append }, claudeCode } };
}

/** `session/new` and `session/load` responses. */
export function translateSessionSetup(sessionId: string, raw: unknown): RigEventBody[] {
  const p = sessionSetupSchema.safeParse(raw);
  if (!p.success) return [unrecognised("session/setup", reasonOf(p.error), raw, sessionId)];
  return [
    clean({
      type: "session_ready",
      sessionId,
      modeId: p.data.modes?.currentModeId,
      configOptions: (p.data.configOptions ?? []).map(configOption),
    }),
  ];
}

/** `session/list` response, newest first. Includes sessions started in plain `claude`. */
export function translateSessionList(raw: unknown): SessionSummary[] {
  const p = sessionListSchema.safeParse(raw);
  if (!p.success) return [];
  return p.data.sessions
    .map((s) =>
      clean({
        sessionId: s.sessionId,
        title: s.title ?? undefined,
        updatedAt: s.updatedAt ?? undefined,
      }),
    )
    .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

/** `session/set_config_option` response: the full updated option list. */
export function translateConfigOptionsResponse(sessionId: string, raw: unknown): RigEventBody[] {
  const p = updateSchemas.configOptions.safeParse(raw);
  if (!p.success)
    return [unrecognised("session/set_config_option", reasonOf(p.error), raw, sessionId)];
  return [
    { type: "config_options", sessionId, configOptions: p.data.configOptions.map(configOption) },
  ];
}

/**
 * Adapter extension notifications (`_`-prefixed methods). Adapter 0.116 also sends each auth change
 * as the ACP `auth/status_update`; `_auth/status_update` carries the same login, so it is dropped.
 */
export function translateExtNotification(method: string, params: unknown): RigEventBody[] {
  if (method === "auth/status_update") return [];
  if (method === "_auth/status_update") {
    const p = authStatusSchema.safeParse(params);
    if (!p.success) return [unrecognised(method, reasonOf(p.error), params)];
    return [clean({ type: "auth_status", ...p.data.authStatus })];
  }
  if (method === "_claude/sdkMessage") return promptRead(method, params);
  return [unrecognised(method, "unknown notification", params)];
}

/** The user's prompt as Claude Code reads it. A subagent's, or one no person wrote, is dropped. */
function promptRead(method: string, params: unknown): RigEventBody[] {
  const raw = rawMessageSchema.safeParse(params);
  if (!raw.success) return [unrecognised(method, reasonOf(raw.error), params)];
  const { sessionId, message } = raw.data;
  if (message.type !== "user" || message.origin?.kind !== "human" || message.parent_tool_use_id) {
    return [];
  }
  const p = promptContentSchema.safeParse(message.message);
  if (!p.success) return [unrecognised(method, reasonOf(p.error), params, sessionId)];
  const { content } = p.data;
  const text = typeof content === "string" ? content : joinText(content);
  return [{ type: "prompt_read", sessionId, text }];
}

function toolContent(item: z.infer<typeof toolContentSchema>): ToolContent {
  if (item.type === "content" && item.content?.type === "text" && item.content.text !== undefined) {
    return { type: "text", text: item.content.text };
  }
  if (item.type === "content") return { type: "other", summary: item.content?.type ?? "content" };
  if (item.type === "diff" && item.path !== undefined && item.newText !== undefined) {
    return { type: "diff", path: item.path, oldText: item.oldText ?? null, newText: item.newText };
  }
  if (item.type === "terminal")
    return { type: "other", summary: `terminal ${item.terminalId ?? ""}`.trim() };
  return { type: "other", summary: item.type };
}

function configOption(o: z.infer<typeof configOptionSchema>): ConfigOption {
  return clean({
    id: o.id,
    name: o.name,
    category: o.category,
    currentValue: o.currentValue,
    options: o.options.map((c) =>
      clean({ value: c.value, name: c.name, description: c.description }),
    ),
  });
}

/**
 * The live rate-limit state riding on a usage update. The meta is a hand-checked SDK shape (no
 * recording yet), so units are normalised defensively: a non-integer utilization between 0 and 1 is
 * a fraction (x100), any integer (0 and 1 included) is already percent, resetsAt below 1e12 is
 * epoch seconds. Still ambiguous until a real sample is recorded: a percent value below 1 with a
 * fraction (0.5 meaning 0.5%) would read as 50%. A malformed value is dropped rather than failing the usage event.
 */
function rateLimitEvent(sessionId: string, raw: unknown): RateLimitEvent | undefined {
  if (raw === undefined) return undefined;
  const p = rateLimitSchema.safeParse(raw);
  if (!p.success) return undefined;
  const { status, resetsAt, rateLimitType, utilization } = p.data;
  return clean<RateLimitEvent>({
    type: "rate_limit",
    sessionId,
    window:
      rateLimitType === "five_hour" || rateLimitType === "seven_day" ? rateLimitType : "other",
    percent:
      utilization === undefined
        ? undefined
        : utilization > 0 && utilization < 1
          ? utilization * 100
          : utilization,
    resetsAt: resetsAt === undefined ? undefined : resetsAt < 1e12 ? resetsAt * 1000 : resetsAt,
    status,
  });
}

function parentOf(meta: ClaudeMeta): string | undefined {
  return meta?.claudeCode?.parentToolUseId;
}

function joinText(blocks: Array<{ type: string; text?: string }>): string {
  return blocks
    .filter((b) => b.type === "text" && b.text !== undefined)
    .map((b) => b.text)
    .join("");
}

function sessionIdOf(raw: unknown): string | undefined {
  const id = (raw as { sessionId?: unknown } | null)?.sessionId;
  return typeof id === "string" ? id : undefined;
}

function unrecognised(
  source: string,
  reason: string,
  raw: unknown,
  sessionId?: string,
): RigEventBody {
  return clean({ type: "unrecognised", sessionId, source, reason, raw });
}

function reasonOf(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
}

/** Drops keys whose value is undefined, so events carry only the fields that arrived. */
function clean<T extends object>(obj: T): T {
  for (const key of Object.keys(obj) as Array<keyof T>) {
    if (obj[key] === undefined) delete obj[key];
  }
  return obj;
}
