/**
 * The observer's reply: zod-checked, then made safe to show.
 * Text is plain (escapes and controls stripped) and length-capped; citations must name ids that
 * were in the window, and an assumption with no real citation is dropped. A reply that fails the
 * check is a skip, never shown. Results feed the panel, events.jsonl and the next observer request.
 * One exception reaches Claude: a fresh-start offer puts the open loops into its
 * hidden starter-prompt request (`offerFreshStart` in app/tabs/fresh-start.ts). Nothing else reaches a prompt.
 */
import { z } from "zod";
import { criticalKeyword, criticalPath } from "../detectors/risk.ts";
import type { ObservedAssumption, RoutingSuggestion } from "../state/events.ts";
import { sanitize, toPlainText } from "../text/sanitize.ts";
import type { ObserverWindow } from "./window.ts";

export const CAPS = {
  overview: 300,
  assumption: 200,
  summary: 80,
  routing: 200,
  recap: 140,
  loop: 100,
} as const;
export const MAX_ASSUMPTIONS = 5;
export const MAX_LOOPS = 8;
const OVERVIEW_LINES = 3;

const cited = z.object({ text: z.string(), cites: z.array(z.string()) });

/**
 * Routing is a forced choice, reason first (small models fill an optional field either never or
 * always). Key order is decoding order under the server's `response_format`.
 */
export const OUTPUT_SCHEMA = z.object({
  overview: z.string(),
  assumptions: z.array(cited),
  summaries: z.record(z.string(), z.string()),
  recap: z.string(),
  open_loops: z.array(z.string()),
  routing_reason: z.string(),
  request_kind: z.enum(["mechanical", "needs_judgement"]),
  mechanical_task: z.string(),
});

/** Sent as the request's `response_format`, so the model's decoding is held to the shape. */
export const OUTPUT_JSON_SCHEMA = z.toJSONSchema(OUTPUT_SCHEMA);

export interface ObserverOutput {
  overview: string;
  assumptions: ObservedAssumption[];
  summaries: Record<string, string>;
  /** The goal of this work and where it stands, for the developer coming back to it. */
  recap?: string;
  /**
   * Raised and not yet closed. For the developer to read; the only prompt they reach is a fresh
   * start's starter-prompt request.
   */
  openLoops: string[];
  routing?: RoutingSuggestion;
}

export type ParsedOutput = { ok: true; value: ObserverOutput } | { ok: false; reason: string };

export function parseObserverOutput(raw: string, window: ObserverWindow): ParsedOutput {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (error) {
    return { ok: false, reason: `not JSON: ${error instanceof Error ? error.message : error}` };
  }
  const parsed = OUTPUT_SCHEMA.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      reason: `bad shape at ${issue?.path.join(".") || "root"}: ${issue?.message}`,
    };
  }
  const out = parsed.data;
  const cites = (ids: string[]) => [...new Set(ids.filter((id) => window.ids.has(id)))];

  const assumptions = out.assumptions
    .map((a) => ({ text: plain(a.text, CAPS.assumption), cites: cites(a.cites) }))
    .filter((a) => a.text !== "" && a.cites.length > 0)
    .slice(0, MAX_ASSUMPTIONS);
  const children = new Set(window.children);
  const summaries = Object.fromEntries(
    Object.entries(out.summaries)
      .filter(([id]) => children.has(id))
      .map(([id, line]) => [id, plain(line, CAPS.summary)] as const)
      .filter(([, line]) => line !== ""),
  );
  const overview = clip(
    out.overview
      .split("\n")
      .map((line) => plain(line, CAPS.overview))
      .filter(Boolean)
      .slice(0, OVERVIEW_LINES)
      .join("\n"),
    CAPS.overview,
  );
  const recap = plain(out.recap, CAPS.recap);
  const openLoops = out.open_loops
    .map((loop) => plain(loop, CAPS.loop))
    .filter(Boolean)
    .slice(0, MAX_LOOPS);
  // An empty recap is absent, so it cannot overwrite a good earlier one.
  const value: ObserverOutput = { overview, assumptions, summaries, openLoops };
  if (recap !== "") value.recap = recap;
  // Mechanical means fully specified: if the agent had to make a choice, it was not.
  if (out.request_kind === "mechanical" && assumptions.length === 0 && !criticalArea(window)) {
    value.routing = {
      task: plain(out.mechanical_task, CAPS.routing) || plain(window.prompt ?? "", CAPS.routing),
      reason: plain(out.routing_reason, CAPS.routing),
      cites: [],
    };
  }
  return { ok: true, value };
}

/**
 * Routing is never for auth, payments, data or migrations, secrets or permissions.
 * The model's call is vetoed when the request or a path the tools touched is in one of the user's
 * critical areas, by the same rules as the risk detector.
 */
function criticalArea(window: ObserverWindow): boolean {
  const prompt = window.prompt ?? "";
  if (criticalKeyword(prompt)) return true;
  const words = prompt.split(/[^A-Za-z0-9_./-]+/).filter(Boolean);
  return [...words, ...window.paths].some((p) => criticalPath(p) !== undefined);
}

/** One line of plain text: escapes and controls gone, whitespace collapsed, capped. */
function plain(text: string, cap: number): string {
  return clip(toPlainText(sanitize(text)).replace(/\s+/g, " ").trim(), cap);
}

function clip(text: string, cap: number): string {
  return text.length <= cap ? text : `${text.slice(0, cap - 1)}…`;
}
