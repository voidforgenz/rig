import type { Theme } from "./theme.ts";

/** Whose move it is: you (a request waits), a tool, Claude, or nobody. */
export type TurnActor = "idle" | "you" | "tool" | "claude";

/** Waiting beats a running tool, which beats Claude working; else idle. */
export function turnActor(s: { waiting: boolean; toolRunning: boolean; busy: boolean }): TurnActor {
  if (s.waiting) return "you";
  if (s.toolRunning) return "tool";
  if (s.busy) return "claude";
  return "idle";
}

/** The foot stripe's colour for an actor. */
export function turnLightColour(t: Theme, actor: TurnActor): string {
  switch (actor) {
    case "you":
      return t.you;
    case "tool":
      return t.tool;
    case "claude":
      return t.claude;
    case "idle":
      return t.border;
  }
}
