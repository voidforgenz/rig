import type { TranscriptState } from "./transcript.ts";

/** Appended to the system prompt after the assumption instruction: outcome first, then the user's next steps. */
export const OUTCOME_INSTRUCTION =
  "Open every reply with one line stating the outcome. Then at most three short bullets. No preamble, no recap. When the user has something to do next, end the reply with a line `Your move:` followed by a numbered list of at most five steps, one action each. Put any command in backticks.";

export const YOUR_MOVE_LINE = /^\s*(?:#{1,6}\s+)?\**Your move:?\**:?\s*$/i;
const STEP_LINE = /^\s*\d+[.)](?:\s+(.*))?$/;
/** The start of a list line still streaming in, before its text. */
const PARTIAL_STEP = /^\s*\d+[.)]?\s*$/;

/**
 * Splits a reply into its body and the trailing "Your move" steps. Only a trailing
 * block counts: prose after the list leaves the reply whole. Empty steps are
 * dropped. While streaming (`final` false) a marker with no steps yet still
 * hides the rest, and so does a last line like `2` or `2.` still arriving.
 */
export function splitYourMove(
  text: string,
  final: boolean,
): { body: string; steps: string[] } | undefined {
  const lines = text.split("\n");
  let marker = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (YOUR_MOVE_LINE.test(lines[i] ?? "")) {
      marker = i;
      break;
    }
  }
  if (marker < 0) return undefined;
  const steps: string[] = [];
  const rest = lines.slice(marker + 1);
  for (const [i, line] of rest.entries()) {
    if (line.trim() === "") continue;
    const step = STEP_LINE.exec(line);
    if (!step) {
      if (!final && i === rest.length - 1 && PARTIAL_STEP.test(line)) break;
      return undefined;
    }
    const text = (step[1] ?? "").trim();
    if (text !== "") steps.push(text);
  }
  if (final && steps.length === 0) return undefined;
  return { body: lines.slice(0, marker).join("\n").trimEnd(), steps };
}

/** The first backticked command in a step. */
export function firstCommand(step: string): string | undefined {
  return /`([^`]+)`/.exec(step)?.[1];
}

/** The tray for the latest settled reply: none while busy, or after a cancelled or failed turn. */
export function trayOf(
  tr: TranscriptState,
  busy: boolean,
): { key: string; steps: string[] } | undefined {
  if (busy) return undefined;
  const { items } = tr;
  let lastUser = -1;
  for (let i = items.length - 1; i >= 0; i--) {
    if (items[i]?.kind === "user") {
      lastUser = i;
      break;
    }
  }
  let agent: { key: string; text: string } | undefined;
  for (const item of items.slice(lastUser + 1)) {
    if (item.kind === "failure") return undefined;
    if (item.kind === "turn_end" && item.stopReason !== "end_turn") return undefined;
    if (item.kind === "agent") agent = item;
  }
  if (!agent) return undefined;
  const split = splitYourMove(agent.text, true);
  return split ? { key: agent.key, steps: split.steps } : undefined;
}
