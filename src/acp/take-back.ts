/**
 * Taking back a prompt Claude Code has not read yet. The adapter's ACP v1 side (0.116.0) can only
 * cancel everything, though Claude Code can drop one message (`Query.cancelAsyncMessage`, which the
 * adapter's v2 side uses as `withdrawPrompt`). Rig runs the adapter itself, so it adds the request.
 *
 * This reaches into the adapter's own objects. take-back.test.ts fails if an upgrade moves them.
 */
import { v1AgentApp } from "../../node_modules/@agentclientprotocol/claude-agent-acp/dist/v1/acp-agent.js";
import { TAKE_BACK_METHOD } from "./prompt-control.ts";

interface Turn {
  events: object;
  promptUuid: string;
  settled: boolean;
  resolve(outcome: { stopReason: "cancelled" }): void;
}

/** The parts of the adapter's `ClaudeAcpAgent` this uses. */
export interface AdapterAgent {
  sessions: Record<
    string,
    | {
        query: { cancelAsyncMessage(uuid: string): Promise<boolean> };
        turnQueue?: Turn[];
        activeTurn?: Turn | null;
      }
    | undefined
  >;
  startTurn(params: PromptParams, events: object, origin?: string): Promise<void>;
  dispose(): Promise<void>;
}

interface PromptParams {
  _meta?: { rig?: { id?: string } } | null;
}

/** Notes which turn each named prompt became; returns the take-back for them. */
export function trackPrompts(agent: AdapterAgent) {
  /** A turn's `events`, the one object both sides hold -> its prompt's id. */
  const ids = new WeakMap<object, string>();
  const startTurn = agent.startTurn.bind(agent);
  agent.startTurn = (params, events, origin) => {
    const id = params._meta?.rig?.id;
    if (id !== undefined) ids.set(events, id);
    return startTurn(params, events, origin);
  };
  return async (sessionId: string, id: string): Promise<boolean> => {
    const session = agent.sessions[sessionId];
    const turn = session?.turnQueue?.find((t) => ids.get(t.events) === id && !t.settled);
    if (!session || !turn || turn === session.activeTurn) return false;
    if (!(await session.query.cancelAsyncMessage(turn.promptUuid))) return false;
    // A cancel that landed meanwhile has settled it already.
    if (!turn.settled) {
      turn.settled = true;
      session.turnQueue = session.turnQueue?.filter((t) => t !== turn) ?? [];
      turn.resolve({ stopReason: "cancelled" });
    }
    return true;
  };
}

/** The adapter's ACP v1 app with `_rig/take_back` added. `onAgent` gets its agent once it connects. */
export function adapterApp(onAgent: (agent: AdapterAgent) => void) {
  let takeBack: ReturnType<typeof trackPrompts> | undefined;
  const app = v1AgentApp(undefined, (created) => {
    const agent = created as unknown as AdapterAgent;
    takeBack = trackPrompts(agent);
    onAgent(agent);
  });
  return app.onRequest(
    TAKE_BACK_METHOD,
    (params: unknown) => params as { sessionId: string; id: string },
    async ({ params }) => ({ taken: (await takeBack?.(params.sessionId, params.id)) ?? false }),
  );
}
