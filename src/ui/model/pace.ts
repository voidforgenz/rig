/** What keeps the clock moving: spinners, animations, and times that count up. */
import type { Accessor } from "solid-js";
import { AGENT_LINGER_MS } from "../panel/sections/agents.tsx";
import { type Arrivals, REVEAL_FRAMES, UNFOLD_FRAMES } from "../theme/motion.ts";
import type { ActiveSession } from "./active-session.ts";
import type { Frames } from "./frames.ts";
import type { LayoutModel } from "./layout.ts";
import type { ProjectScore } from "./score.ts";
import type { Tray } from "./tray.ts";

export function keepTime(opts: {
  active: ActiveSession;
  frames: Frames;
  arrivals: Accessor<Arrivals["at"]>;
  layout: LayoutModel;
  score: ProjectScore;
  tray: Tray;
  motion(): boolean;
  /** The model server is on its way up. */
  preparing(): boolean;
}): void {
  const { active, frames, arrivals, layout, score, tray, motion } = opts;
  const { tick, clock } = frames;
  const { view, busy } = active;
  const panelShown = () => !layout.panel().narrow;
  /** An arrival flash, a prose reveal, a section unfold or the ticker's empty state is animating. */
  const animating = () => {
    if (!motion()) return false;
    // The ticker's empty-state prompt blinks while no tool has run and no tray takes its place.
    const ranTool = () =>
      view()
        .transcript()
        .items.some((item) => item.kind === "tool");
    if (layout.ticker() && ((!tray.shown() && !ranTool()) || score.tools.running())) return true;
    if (panelShown() && (score.added.running() || score.removed.running())) return true;
    const frame = tick();
    for (const at of arrivals().values()) {
      if (frame - at < REVEAL_FRAMES) return true;
    }
    return Object.values(layout.openedAt()).some((at) => frame - at < UNFOLD_FRAMES);
  };
  /** A finished subagent is still on its row, so the clock has to reach its fade. */
  const agentLingering = () =>
    Object.values(view().subagents().byId).some(
      (e) =>
        e.status === "done" && e.endedAt !== undefined && clock() - e.endedAt < AGENT_LINGER_MS,
    );
  frames.run(() => ({
    running:
      busy() ||
      active.runningAgents().length > 0 ||
      active.tabs.tabs().tabs.some((tab) => tab.status === "running"),
    waitingOnYou: Object.values(active.tabs.waiting()).some((w) =>
      w.requests.some((r) => r.kind === "permission"),
    ),
    animating: animating(),
    counting:
      opts.preparing() ||
      Object.keys(active.tabs.progress()).length > 0 ||
      view().health().turn !== undefined ||
      agentLingering() ||
      // The panel foot's TIME runs once it has something to time.
      (panelShown() && score.since() !== undefined),
    motion: motion(),
  }));
}
