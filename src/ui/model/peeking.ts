/** The subagent open in the peek view. */
import { type Accessor, createSignal } from "solid-js";
import type { SubagentEntry } from "../../state/subagents.ts";
import type { ActiveSession } from "./active-session.ts";

export interface Peeking {
  id: Accessor<string | undefined>;
  entry(): SubagentEntry | undefined;
  /** `2 of 3`. */
  position(): string;
  open(sessionId: string): void;
  /** Ctrl+O: the newest running subagent, else the newest. */
  openLatest(): void;
  step(by: number): void;
  close(): void;
}

export function createPeeking(active: ActiveSession): Peeking {
  const [id, setId] = createSignal<string>();
  const agents = () => active.view().subagents();
  const index = () => agents().order.indexOf(id() ?? "");
  return {
    id,
    entry() {
      const open = id();
      return open === undefined ? undefined : agents().byId[open];
    },
    position: () => `${index() + 1} of ${agents().order.length}`,
    open: (sessionId) => void setId(sessionId),
    openLatest() {
      const latest = active.runningAgents().at(-1) ?? agents().order.at(-1);
      if (latest) setId(latest);
    },
    step(by) {
      const { order } = agents();
      const next = order[(index() + by + order.length) % order.length];
      if (next) setId(next);
    },
    close: () => void setId(undefined),
  };
}
