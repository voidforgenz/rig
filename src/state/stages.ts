/** One item of the agent's task list. */
export interface PlanEntry {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

/** The five stages a round of work walks, in order. */
export const STAGES = ["design", "architecture", "quality", "testing", "performance"] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  design: "DESIGN",
  architecture: "ARCH",
  quality: "QUALITY",
  testing: "TESTS",
  performance: "PERF",
};

/** Appended to the system prompt after the outcome instruction: the tag the todo strip reads. */
export const STAGE_INSTRUCTION =
  "When you keep a todo list, start each item with its stage and a colon: `design:`, `architecture:`, `quality:`, `testing:` or `performance:`. Work through the stages in that order. Leave a stage out when it has nothing to do.";

const ALIASES: Record<string, Stage> = {
  design: "design",
  architecture: "architecture",
  arch: "architecture",
  "code quality": "quality",
  quality: "quality",
  testing: "testing",
  tests: "testing",
  test: "testing",
  performance: "performance",
  perf: "performance",
};
const NAMES = "design|architecture|arch|code quality|quality|testing|tests|test|performance|perf";
/** `[Design] x`, with or without a separator after the bracket. */
const BRACKETED = new RegExp(`^\\s*\\[\\s*(${NAMES})\\s*\\]\\s*[:\\-–]?\\s*(.*)$`, "i");
/** `design: x`, or `Design - x` with a spaced dash (so `test-driven` is not a tag). */
const BARE = new RegExp(`^\\s*(${NAMES})(?:\\s*:|\\s+[-–]\\s)\\s*(.*)$`, "i");

/** A todo's stage tag and the text after it; an untagged todo keeps its text whole. */
export function stageOf(content: string): { stage?: Stage; text: string } {
  const m = BRACKETED.exec(content) ?? BARE.exec(content);
  const stage = m?.[1] === undefined ? undefined : ALIASES[m[1].toLowerCase()];
  return stage === undefined ? { text: content } : { stage, text: m?.[2] ?? "" };
}

/** The task being worked on: the first in progress, else the first pending. */
export function currentTask(tasks: PlanEntry[]): PlanEntry | undefined {
  return tasks.find((e) => e.status === "in_progress") ?? tasks.find((e) => e.status === "pending");
}

export type StageState = "done" | "current" | "pending" | "none";

/**
 * Each stage's state: current when it holds the task being worked on, done when all its todos are
 * completed, pending when some are not, none when it has no todos. A stage with no todos here that
 * an earlier session finished (`carried`) is done.
 */
export function stageStates(
  entries: PlanEntry[],
  carried: readonly Stage[] = [],
): Record<Stage, StageState> {
  const now = currentTask(entries);
  const at = now === undefined ? undefined : stageOf(now.content).stage;
  const states = {} as Record<Stage, StageState>;
  for (const stage of STAGES) {
    const own = entries.filter((e) => stageOf(e.content).stage === stage);
    states[stage] =
      own.length === 0
        ? carried.includes(stage)
          ? "done"
          : "none"
        : stage === at
          ? "current"
          : own.every((e) => e.status === "completed")
            ? "done"
            : "pending";
  }
  return states;
}

/** The stages the todo strip shows done, in stage order: what a handoff carries on. */
export function doneStages(entries: PlanEntry[], carried: readonly Stage[] = []): Stage[] {
  const states = stageStates(entries, carried);
  return STAGES.filter((stage) => states[stage] === "done");
}
