/**
 * zod schemas for inbound adapter traffic. Shapes follow ACP v1 (+ unstable subagents)
 * as sent by claude-agent-acp. test/fixtures holds two sets: the scenario fixtures, recorded
 * against 0.99.1, and `adapter-0116-*` (a turn, tools, a question, a subagent, a load), recorded
 * against 0.116.0, the pinned version. Unknown keys are ignored;
 * a missing or mistyped field makes the translator emit an `unrecognised` event.
 *
 * `_meta` shapes live here as definitions only; claude-meta.ts is the one module that reads them.
 */
import { z } from "zod";

const optionalString = z
  .string()
  .nullish()
  .transform((v) => v ?? undefined);

export const claudeMetaSchema = z
  .object({
    claudeCode: z
      .object({ toolName: z.string().optional(), parentToolUseId: z.string().optional() })
      .optional(),
    "_claude/model": z.string().optional(),
    /** Kept raw so a malformed value never fails the usage update; see `rateLimitSchema`. */
    "_claude/rateLimit": z.unknown().optional(),
  })
  .nullish();

/** The SDK's `SDKRateLimitInfo` (the adapter forwards it on usage updates). Parsed leniently. */
export const rateLimitSchema = z.object({
  /** A status this build doesn't know reads as allowed, so a new SDK value doesn't drop the percent. */
  status: z
    .string()
    .transform((v) => (v === "allowed_warning" || v === "rejected" ? v : ("allowed" as const))),
  resetsAt: z.number().optional(),
  rateLimitType: z.string().optional(),
  utilization: z.number().optional(),
});

export const contentBlockSchema = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  data: z.string().optional(),
  mimeType: z.string().optional(),
});

export const toolContentSchema = z.looseObject({
  type: z.string(),
  content: contentBlockSchema.optional(),
  path: z.string().optional(),
  oldText: z.string().nullish(),
  newText: z.string().optional(),
  terminalId: z.string().optional(),
});

export const toolStatusSchema = z.enum(["pending", "in_progress", "completed", "failed"]);

export const configOptionSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: optionalString,
  currentValue: z.string(),
  options: z.array(z.object({ value: z.string(), name: z.string(), description: optionalString })),
});

export const sessionNotificationSchema = z.object({
  sessionId: z.string(),
  update: z.looseObject({ sessionUpdate: z.string() }),
});

export const updateSchemas = {
  chunk: z.object({
    content: contentBlockSchema,
    messageId: z.string().nullish(),
    _meta: claudeMetaSchema,
  }),
  toolCall: z.object({
    toolCallId: z.string(),
    title: optionalString,
    name: optionalString,
    kind: optionalString,
    status: toolStatusSchema.nullish(),
    content: z.array(toolContentSchema).nullish(),
    rawInput: z.unknown().optional(),
    rawOutput: z.unknown().optional(),
    _meta: claudeMetaSchema,
  }),
  usage: z.object({
    used: z.number(),
    size: z.number(),
    cost: z.object({ amount: z.number(), currency: z.string() }).nullish(),
    _meta: claudeMetaSchema,
  }),
  commands: z.object({
    availableCommands: z.array(
      z.object({
        name: z.string(),
        description: z.string(),
        input: z.object({ hint: z.string() }).nullish(),
      }),
    ),
  }),
  configOptions: z.object({ configOptions: z.array(configOptionSchema) }),
  mode: z.object({ currentModeId: z.string() }),
  sessionInfo: z.object({ title: optionalString, updatedAt: optionalString }),
  subagent: z.object({
    sessionId: z.string(),
    title: optionalString,
    description: optionalString,
    state: z.object({ state: z.string(), stopReason: optionalString }),
  }),
  plan: z.object({
    entries: z.array(
      z.object({
        content: z.string(),
        status: z.enum(["pending", "in_progress", "completed"]),
      }),
    ),
  }),
  sessionMessage: z.object({
    messageId: z.string(),
    senderSessionId: z.string(),
    recipientSessionId: z.string(),
    content: z.array(contentBlockSchema),
  }),
};

export const compactOutputSchema = z.object({
  trigger: z.string().optional(),
  preTokens: z.number(),
  postTokens: z.number(),
  durationMs: z.number().optional(),
});

export const permissionRequestSchema = z.object({
  sessionId: z.string(),
  toolCall: z.object({
    toolCallId: z.string(),
    title: optionalString,
    name: optionalString,
    kind: optionalString,
    content: z.array(toolContentSchema).nullish(),
    rawInput: z.unknown().optional(),
    _meta: claudeMetaSchema,
  }),
  options: z.array(
    z.object({
      optionId: z.string(),
      name: z.string(),
      kind: z.enum(["allow_once", "allow_always", "reject_once", "reject_always"]),
    }),
  ),
});

const choiceSchema = z.object({
  const: z.string(),
  title: z.string(),
  description: optionalString,
});

export const questionFieldSchema = z.object({
  title: optionalString,
  description: optionalString,
  type: z.enum(["string", "array"]),
  oneOf: z.array(choiceSchema).optional(),
  items: z.object({ anyOf: z.array(choiceSchema) }).optional(),
});

export const elicitationSchema = z.object({
  sessionId: z.string(),
  toolCallId: z.string(),
  mode: z.literal("form"),
  message: z.string(),
  requestedSchema: z.object({ properties: z.record(z.string(), z.unknown()) }),
});

/** A raw Claude Code message the adapter passes on; only the user's own prompts are asked for. */
export const rawMessageSchema = z.object({
  sessionId: z.string(),
  message: z.object({
    type: z.string(),
    parent_tool_use_id: z.string().nullish(),
    origin: z.object({ kind: z.string() }).nullish(),
    message: z.unknown().optional(),
  }),
});

export const promptContentSchema = z.object({
  content: z.union([z.string(), z.array(z.object({ type: z.string(), text: optionalString }))]),
});

export const promptResultSchema = z.object({ stopReason: z.string() });

export const sessionSetupSchema = z.object({
  modes: z.object({ currentModeId: z.string() }).nullish(),
  configOptions: z.array(configOptionSchema).nullish(),
});

export const sessionListSchema = z.object({
  sessions: z.array(
    z.object({
      sessionId: z.string(),
      title: z.string().nullish(),
      updatedAt: z.string().nullish(),
    }),
  ),
});

export const authStatusSchema = z.object({
  authStatus: z.object({ kind: z.string(), label: z.string().optional() }),
});
