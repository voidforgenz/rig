import { describe, expect, test } from "bun:test";
import { ClaudeAcpAgent } from "../../../node_modules/@agentclientprotocol/claude-agent-acp/dist/v1/acp-agent.js";
import { type AdapterAgent, trackPrompts } from "../../../src/acp/take-back.ts";

const ADAPTER = "node_modules/@agentclientprotocol/claude-agent-acp/dist/v1/acp-agent.js";

test("the adapter still has what a take-back reaches into", async () => {
  expect(typeof ClaudeAcpAgent.prototype.prompt).toBe("function");
  expect(typeof (ClaudeAcpAgent.prototype as unknown as AdapterAgent).startTurn).toBe("function");
  const source = await Bun.file(ADAPTER).text();
  expect(source).toContain('async startTurn(params, events, origin = "client")');
  expect(source).toContain("await this.startTurn(params, events, origin);");
  expect(source).toMatch(/const turn = \{\s+received,\s+promptUuid,\s+events,/);
  expect(source).toContain("session.turnQueue.push(turn);");
  expect(source).toContain(".cancelAsyncMessage;");
});

type Turn = NonNullable<NonNullable<AdapterAgent["sessions"][string]>["turnQueue"]>[number];

function setup(dropped: boolean) {
  const asked: string[] = [];
  const outcomes: unknown[] = [];
  const session = {
    query: {
      cancelAsyncMessage: async (uuid: string) => {
        asked.push(uuid);
        return dropped;
      },
    },
    turnQueue: [] as Turn[],
    activeTurn: null as Turn | null,
  };
  const agent: AdapterAgent = {
    sessions: { s: session },
    async startTurn(_params, events) {
      session.turnQueue.push({
        events,
        promptUuid: `uuid-${session.turnQueue.length}`,
        settled: false,
        resolve: (outcome) => outcomes.push(outcome),
      });
    },
    dispose: async () => {},
  };
  const takeBack = trackPrompts(agent);
  const start = (id: string) => agent.startTurn({ _meta: { rig: { id } } }, {});
  return { session, asked, outcomes, takeBack, start };
}

describe("trackPrompts", () => {
  test("takes back the named prompt alone, and ends its request", async () => {
    const s = setup(true);
    await s.start("e1");
    await s.start("e2");
    expect(await s.takeBack("s", "e2")).toBe(true);
    expect(s.asked).toEqual(["uuid-1"]);
    expect(s.outcomes).toEqual([{ stopReason: "cancelled" }]);
    expect(s.session.turnQueue.map((t) => t.promptUuid)).toEqual(["uuid-0"]);
    expect(await s.takeBack("s", "e2")).toBe(false);
  });

  test("leaves a prompt Claude Code has already taken", async () => {
    const s = setup(false);
    await s.start("e1");
    expect(await s.takeBack("s", "e1")).toBe(false);
    expect(s.outcomes).toEqual([]);
    expect(s.session.turnQueue).toHaveLength(1);
  });

  test("never touches the running turn, an unknown prompt or an unknown session", async () => {
    const s = setup(true);
    await s.start("e1");
    s.session.activeTurn = s.session.turnQueue[0] ?? null;
    expect(await s.takeBack("s", "e1")).toBe(false);
    expect(await s.takeBack("s", "e9")).toBe(false);
    expect(await s.takeBack("other", "e1")).toBe(false);
    expect(s.asked).toEqual([]);
  });
});
