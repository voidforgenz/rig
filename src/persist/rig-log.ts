/**
 * `~/.rig/sessions/<acp-session-id>/events.jsonl`: the Rig-only events the adapter's
 * replay can't give back. It stores permission requests and outcomes, questions and answers; flags
 * re-derive from the replayed tool calls. Writes are batched on a timer, never one per event, and
 * each line is zod-checked on read so a corrupt line is skipped, not fatal.
 */

import { readFileSync } from "node:fs";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { EventLog } from "../state/event-log.ts";
import type { RestoredItem, RigEvent, RigEventBody, StoredRecord } from "../state/events.ts";
import type { PlanEntry } from "../state/stages.ts";
import { roundOf } from "../state/tasks.ts";

const VERSION = 1;
export const FLUSH_MS = 1000;

const STORED = new Set([
  "permission_request",
  "permission_outcome",
  "question",
  "question_answer",
  "observer_result",
  "plan",
]);

const ids = { sessionId: z.string(), toolCallId: z.string(), at: z.number() };
const toolContent = z.union([
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({
    type: z.literal("diff"),
    path: z.string(),
    oldText: z.string().nullable(),
    newText: z.string(),
  }),
  z.object({ type: z.literal("other"), summary: z.string() }),
]);

const cited = z.object({ text: z.string(), cites: z.array(z.string()) });

const RECORD = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("plan"),
    sessionId: z.string(),
    at: z.number(),
    entries: z.array(
      z.object({ content: z.string(), status: z.enum(["pending", "in_progress", "completed"]) }),
    ),
  }),
  z.object({
    type: z.literal("permission_request"),
    ...ids,
    title: z.string(),
    toolName: z.string().optional(),
    toolKind: z.string().optional(),
    rawInput: z.unknown().optional(),
    content: z.array(toolContent),
    options: z.array(
      z.object({
        optionId: z.string(),
        name: z.string(),
        kind: z.enum(["allow_once", "allow_always", "reject_once", "reject_always"]),
      }),
    ),
    isPlanApproval: z.boolean(),
  }),
  z.object({ type: z.literal("permission_outcome"), ...ids, optionId: z.string().optional() }),
  z.object({
    type: z.literal("question"),
    ...ids,
    message: z.string(),
    questions: z.array(
      z.object({
        fieldId: z.string(),
        header: z.string(),
        text: z.string(),
        multiSelect: z.boolean(),
        choices: z.array(
          z.object({ value: z.string(), label: z.string(), description: z.string().optional() }),
        ),
        customFieldId: z.string().optional(),
      }),
    ),
  }),
  z.object({
    type: z.literal("question_answer"),
    ...ids,
    action: z.enum(["accept", "decline", "cancel"]),
  }),
  z.object({
    type: z.literal("observer_result"),
    sessionId: z.string(),
    at: z.number(),
    model: z.string(),
    overview: z.string(),
    assumptions: z.array(cited),
    summaries: z.record(z.string(), z.string()),
    recap: z.string().optional(),
    openLoops: z.array(z.string()).optional(),
    routing: z
      .object({ task: z.string(), reason: z.string(), cites: z.array(z.string()) })
      .optional(),
  }),
]);

const LINE = z.object({ v: z.literal(VERSION) }).passthrough();

/** ACP session ids become directory names, so only plain file-name characters are allowed. */
export function sessionLogPath(root: string, sessionId: string): string | undefined {
  if (!/^[A-Za-z0-9._-]+$/.test(sessionId) || /^\.+$/.test(sessionId)) return undefined;
  return join(root, "sessions", sessionId, "events.jsonl");
}

export interface RigLogRead {
  records: StoredRecord[];
  /** Lines that were not valid JSON, not this version, or not a known record. */
  skipped: number;
}

export function readRigLog(root: string, sessionId: string): RigLogRead {
  const path = sessionLogPath(root, sessionId);
  try {
    return parseRigLog(path ? readFileSync(path, "utf8") : "");
  } catch {
    return { records: [], skipped: 0 };
  }
}

/** `readRigLog` without blocking the event loop, for reading many sessions at once (/resume). */
export async function readRigLogAsync(root: string, sessionId: string): Promise<RigLogRead> {
  const path = sessionLogPath(root, sessionId);
  try {
    return parseRigLog(path ? await readFile(path, "utf8") : "");
  } catch {
    return { records: [], skipped: 0 };
  }
}

function parseRigLog(text: string): RigLogRead {
  const records: StoredRecord[] = [];
  let skipped = 0;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      skipped++;
      continue;
    }
    const versioned = LINE.safeParse(json);
    const record = versioned.success ? RECORD.safeParse(versioned.data) : undefined;
    if (record?.success) records.push(record.data as StoredRecord);
    else skipped++;
  }
  return { records, skipped };
}

export interface RigLogWriter {
  /** Writes everything buffered so far. */
  flush(): Promise<void>;
  /** Stops listening, then flushes. */
  dispose(): Promise<void>;
}

export interface RigLogWriterOptions {
  log: EventLog;
  /** The Rig home, `~/.rig` unless RIG_HOME says otherwise. */
  root: string;
  intervalMs?: number;
  /** Disk errors go here (the debug log); they never reach the UI. */
  onError?: (message: string) => void;
  append?: (path: string, text: string) => Promise<void>;
}

const appendText = async (path: string, text: string) => {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, text, "utf8");
};

/** Buffers one tab's Rig-only events and appends them to the tab's main session file. */
export function createRigLogWriter(opts: RigLogWriterOptions): RigLogWriter {
  const append = opts.append ?? appendText;
  const onError = opts.onError ?? (() => {});
  /** The tab's main session; subagent requests are saved with it. */
  let main: string | undefined;
  let pending: Array<{ session: string; line: string }> = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let writing: Promise<void> = Promise.resolve();

  const flush = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const batch = pending;
    pending = [];
    writing = writing.then(() => write(batch));
    return writing;
  };

  const write = async (batch: Array<{ session: string; line: string }>) => {
    const bySession = new Map<string, string[]>();
    for (const { session, line } of batch) {
      bySession.set(session, [...(bySession.get(session) ?? []), line]);
    }
    for (const [session, lines] of bySession) {
      const path = sessionLogPath(opts.root, session);
      if (!path) {
        onError(`rig events for ${session} not saved: not a safe file name`);
        continue;
      }
      try {
        await append(path, `${lines.join("\n")}\n`);
      } catch (error) {
        onError(
          `rig events for ${session} not saved: ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  };

  const unsubscribe = opts.log.subscribe((events) => {
    for (const event of events) {
      if (event.type === "session_ready") main = event.sessionId;
      else if (
        main !== undefined &&
        STORED.has(event.type) &&
        // A restored observer result or plan is already on disk.
        !(
          (event.type === "observer_result" || event.type === "plan") &&
          event.savedAt !== undefined
        )
      ) {
        const { seq: _, ...body } = event;
        pending.push({ session: main, line: JSON.stringify({ v: VERSION, ...body }) });
      }
    }
    if (pending.length > 0 && timer === undefined) {
      timer = setTimeout(() => void flush(), opts.intervalMs ?? FLUSH_MS);
    }
  });

  return {
    flush,
    dispose() {
      unsubscribe();
      return flush();
    },
  };
}

/**
 * The `restored` event for a resumed session: each saved request with its latest answer, anchored
 * to the main-transcript tool call it belongs with (a subagent's sits after the Agent call that ran
 * it). Requests with no replayed tool call are orphans. Undefined when there is nothing to show.
 */
export function restoreEvent(
  sessionId: string,
  read: RigLogRead,
  replayed: readonly RigEvent[],
): RigEventBody | undefined {
  const tools = new Map<string, { sessionId: string; parentToolUseId?: string }>();
  for (const e of replayed) {
    if (e.type !== "tool_call" && e.type !== "tool_call_update") continue;
    const known = tools.get(e.toolCallId);
    tools.set(e.toolCallId, {
      sessionId: e.sessionId,
      ...((e.parentToolUseId ?? known?.parentToolUseId)
        ? { parentToolUseId: e.parentToolUseId ?? known?.parentToolUseId }
        : {}),
    });
  }
  const anchorOf = (toolCallId: string): string | undefined => {
    const tool = tools.get(toolCallId);
    if (!tool) return undefined;
    if (tool.sessionId === sessionId) return toolCallId;
    const parent = tool.parentToolUseId && tools.get(tool.parentToolUseId);
    return parent && parent.sessionId === sessionId ? tool.parentToolUseId : undefined;
  };

  const byTool = new Map<string, RestoredItem>();
  let skipped = read.skipped;
  for (const r of read.records) {
    if (r.type === "observer_result") continue; // restoreObserver's
    if (r.type === "plan") continue; // lastPlan's
    const item = byTool.get(r.toolCallId);
    switch (r.type) {
      case "permission_request":
        byTool.set(r.toolCallId, { kind: "permission", request: r, answered: false });
        break;
      case "question":
        byTool.set(r.toolCallId, { kind: "question", request: r });
        break;
      case "permission_outcome":
        if (item?.kind !== "permission") skipped++;
        else {
          const { optionId: _, ...rest } = item;
          byTool.set(
            r.toolCallId,
            r.optionId === undefined
              ? { ...rest, answered: true }
              : { ...rest, answered: true, optionId: r.optionId },
          );
        }
        break;
      case "question_answer":
        if (item?.kind !== "question") skipped++;
        else byTool.set(r.toolCallId, { ...item, action: r.action });
        break;
    }
  }

  const items: RestoredItem[] = [];
  const orphans: RestoredItem[] = [];
  for (const [toolCallId, item] of byTool) {
    const anchor = anchorOf(toolCallId);
    if (anchor === undefined) orphans.push(item);
    else items.push({ ...item, anchor });
  }
  if (items.length === 0 && orphans.length === 0 && skipped === 0) return undefined;
  return { type: "restored", sessionId, items, orphans, skipped };
}

/**
 * The observer's saved runs, merged into one result for a resumed session: the
 * last overview (with when it was made), every assumption once, all subagent summaries. The recap and
 * open loops are the last run's that has them, not a union. A saved routing suggestion is stale by
 * then, so it is not restored.
 */
export function restoreObserver(sessionId: string, read: RigLogRead): RigEventBody | undefined {
  const runs = read.records.filter(
    (r): r is Extract<StoredRecord, { type: "observer_result" }> => r.type === "observer_result",
  );
  const last = runs.at(-1);
  if (!last) return undefined;
  const seen = new Set<string>();
  const assumptions = runs
    .flatMap((r) => r.assumptions)
    .filter((a) => {
      const key = a.text.toLowerCase().replace(/\s+/g, " ").trim();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const recap = runs.findLast((r) => r.recap !== undefined)?.recap;
  const openLoops = runs.findLast((r) => r.openLoops !== undefined)?.openLoops;
  return {
    type: "observer_result",
    sessionId,
    model: last.model,
    overview: last.overview,
    assumptions,
    summaries: Object.assign({}, ...runs.map((r) => r.summaries)),
    ...(recap !== undefined ? { recap } : {}),
    ...(openLoops !== undefined ? { openLoops } : {}),
    savedAt: last.at,
  };
}

/**
 * The session's task list as last saved: each `plan` event carries the whole list. The file also
 * holds its subagents' plans, under their own session ids, so those are skipped.
 */
export function lastPlan(read: RigLogRead, sessionId: string): PlanEntry[] {
  return lastPlanRecord(read, sessionId)?.entries ?? [];
}

function lastPlanRecord(read: RigLogRead, sessionId: string) {
  return read.records.findLast(
    (r): r is Extract<StoredRecord, { type: "plan" }> =>
      r.type === "plan" && r.sessionId === sessionId,
  );
}

/**
 * The `plan` event for a resumed session: the adapter's replay has no task list (fixture
 * resume-replay), so the saved one comes back with the round the saved plans reached, unless the
 * replay brought its own.
 */
export function restorePlan(
  sessionId: string,
  read: RigLogRead,
  replayed: readonly RigEvent[],
): RigEventBody | undefined {
  if (replayed.some((e) => e.type === "plan" && e.sessionId === sessionId)) return undefined;
  const saved = lastPlanRecord(read, sessionId);
  if (!saved) return undefined;
  const plans = read.records.flatMap((r) =>
    r.type === "plan" && r.sessionId === sessionId ? [r.entries] : [],
  );
  return {
    type: "plan",
    sessionId,
    entries: saved.entries,
    savedAt: saved.at,
    round: roundOf(plans),
  };
}
