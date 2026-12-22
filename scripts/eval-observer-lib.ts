/**
 * The observer eval set: labelled windows in `eval/observer/*.json`, written as compact
 * steps that become the same Rig events the observer reads in a tab. Pure: the CLI
 * (`eval-observer.ts`) does the llama-server calls.
 */
import { z } from "zod";
import type { ObserverOutput } from "../src/observer/output.ts";
import type { RigEventBody } from "../src/state/events.ts";

export const EVAL_SESSION = "eval-main";

const step = z.union([
  z.object({ prompt: z.string() }).strict(),
  z.object({ agent: z.string(), id: z.string(), in: z.string().optional() }).strict(),
  z.object({ thought: z.string(), id: z.string(), in: z.string().optional() }).strict(),
  z
    .object({
      tool: z.string(),
      id: z.string(),
      status: z.enum(["pending", "in_progress", "completed", "failed"]).optional(),
      command: z.string().optional(),
      output: z.string().optional(),
      in: z.string().optional(),
    })
    .strict(),
  z
    .object({
      subagent: z.string(),
      type: z.string(),
      title: z.string().optional(),
      state: z.enum(["running", "done", "failed"]),
    })
    .strict(),
]);

const EVAL_WINDOW = z
  .object({
    id: z.string().min(1),
    /** Why the labels are what they are. */
    note: z.string().min(1),
    steps: z.array(step).min(1),
    labels: z
      .object({
        routing: z.enum(["mechanical", "keep"]),
        /** Implicit assumptions the observer should catch; `match` = any of these terms. */
        assumptions: z.array(
          z.object({ about: z.string(), match: z.array(z.string().min(1)).min(1) }).strict(),
        ),
        /** Loops still open at the end of the window; absent means none expected. */
        open_loops: z
          .array(z.object({ about: z.string(), match: z.array(z.string().min(1)).min(1) }).strict())
          .optional(),
      })
      .strict(),
  })
  .strict();

export type EvalStep = z.infer<typeof step>;
export type EvalWindow = z.infer<typeof EVAL_WINDOW>;

export function parseEvalWindow(json: unknown, file: string): EvalWindow {
  const parsed = EVAL_WINDOW.safeParse(json);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new Error(`${file}: ${issue?.path.join(".") || "root"}: ${issue?.message}`);
}

export function toEvents(steps: EvalStep[]): RigEventBody[] {
  return steps.map((s): RigEventBody => {
    if ("prompt" in s) return { type: "user_prompt", sessionId: EVAL_SESSION, text: s.prompt };
    if ("agent" in s || "thought" in s) {
      const agent = "agent" in s;
      return {
        type: "message_chunk",
        sessionId: s.in ?? EVAL_SESSION,
        role: agent ? "agent" : "thought",
        messageId: s.id,
        text: agent ? s.agent : s.thought,
      };
    }
    if ("tool" in s) {
      const body: RigEventBody = {
        type: "tool_call",
        sessionId: s.in ?? EVAL_SESSION,
        toolCallId: s.id,
        title: s.tool,
        status: s.status ?? "completed",
      };
      if (s.command !== undefined) body.rawInput = { command: s.command };
      if (s.output !== undefined) body.content = [{ type: "text", text: s.output }];
      return body;
    }
    const body: RigEventBody = {
      type: "subagent",
      sessionId: EVAL_SESSION,
      childSessionId: s.subagent,
      agentType: s.type,
      state: s.state === "running" ? "running" : "idle",
    };
    if (s.title !== undefined) body.title = s.title;
    if (s.state !== "running") body.stopReason = s.state === "done" ? "end_turn" : "error";
    return body;
  });
}

export type Routing = "mechanical" | "keep";

export interface WindowScore {
  id: string;
  skipped: boolean;
  labelled: number;
  hits: number;
  falseAlarms: number;
  loopLabelled: number;
  loopHits: number;
  /** Reported loops that match no label. */
  falseLoops: number;
  routing: { expected: Routing; got: Routing | "skipped" };
}

/** `output` is undefined when the reply was skipped (not JSON, wrong shape, or an error). */
export function scoreWindow(
  w: EvalWindow,
  output: (Pick<ObserverOutput, "assumptions" | "routing"> & { openLoops?: string[] }) | undefined,
): WindowScore {
  const labels = w.labels.assumptions;
  const loopLabels = w.labels.open_loops ?? [];
  const base = { id: w.id, labelled: labels.length, loopLabelled: loopLabels.length };
  if (!output) {
    return {
      ...base,
      skipped: true,
      hits: 0,
      falseAlarms: 0,
      loopHits: 0,
      falseLoops: 0,
      routing: { expected: w.labels.routing, got: "skipped" },
    };
  }
  const mentions = (text: string, label: (typeof labels)[number]) =>
    label.match.some((term) => text.toLowerCase().includes(term.toLowerCase()));
  const hits = labels.filter((label) =>
    output.assumptions.some((a) => mentions(a.text, label)),
  ).length;
  const falseAlarms = output.assumptions.filter(
    (a) => !labels.some((l) => mentions(a.text, l)),
  ).length;
  const loops = output.openLoops ?? [];
  const loopHits = loopLabels.filter((label) => loops.some((l) => mentions(l, label))).length;
  const falseLoops = loops.filter((l) => !loopLabels.some((label) => mentions(l, label))).length;
  return {
    ...base,
    skipped: false,
    hits,
    falseAlarms,
    loopHits,
    falseLoops,
    routing: { expected: w.labels.routing, got: output.routing ? "mechanical" : "keep" },
  };
}

export interface EvalSummary {
  model: string;
  windows: number;
  skipped: number;
  /** Labelled assumptions caught / labelled assumptions. */
  assumptionHitRate: number;
  /** Labelled open loops caught / labelled open loops. */
  loopHitRate: number;
  /** Reported open loops that match no label (a window with no label expects none). */
  falseLoops: number;
  /** Reported assumptions that match no label. */
  falseAlarms: number;
  /** Windows with no labelled assumption where the model still reported one. */
  falseAlarmWindows: number;
  /** expected -> got. */
  routing: Record<Routing, Record<Routing | "skipped", number>>;
  /** "keep" work called mechanical: the error that would hand real work to a local model. */
  falseMechanical: number;
  p50Ms: number;
  p95Ms: number;
}

export function summarise(
  model: string,
  results: Array<WindowScore & { ms: number }>,
): EvalSummary {
  const routing: EvalSummary["routing"] = {
    mechanical: { mechanical: 0, keep: 0, skipped: 0 },
    keep: { mechanical: 0, keep: 0, skipped: 0 },
  };
  for (const r of results) routing[r.routing.expected][r.routing.got]++;
  const labelled = results.reduce((n, r) => n + r.labelled, 0);
  const loopLabelled = results.reduce((n, r) => n + r.loopLabelled, 0);
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  const rank = (p: number) => ms[Math.max(0, Math.ceil(p * ms.length) - 1)] ?? 0;
  return {
    model,
    windows: results.length,
    skipped: results.filter((r) => r.skipped).length,
    assumptionHitRate: labelled === 0 ? 1 : results.reduce((n, r) => n + r.hits, 0) / labelled,
    loopHitRate:
      loopLabelled === 0 ? 1 : results.reduce((n, r) => n + r.loopHits, 0) / loopLabelled,
    falseLoops: results.reduce((n, r) => n + r.falseLoops, 0),
    falseAlarms: results.reduce((n, r) => n + r.falseAlarms, 0),
    falseAlarmWindows: results.filter((r) => r.labelled === 0 && r.falseAlarms > 0).length,
    routing,
    falseMechanical: routing.keep.mechanical,
    p50Ms: rank(0.5),
    p95Ms: rank(0.95),
  };
}
