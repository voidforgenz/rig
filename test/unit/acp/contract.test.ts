import { describe, expect, test } from "bun:test";
import { sessionListSchema } from "../../../src/acp/schemas.ts";
import type { RigEventBody, RigEventType } from "../../../src/state/events.ts";
import {
  ADAPTER_0116_FIXTURES,
  FIXTURE_NAMES,
  loadFixture,
  translateFixture,
} from "../../support/fixtures.ts";

type Body<T extends RigEventType> = Extract<RigEventBody, { type: T }>;

function ofType<T extends RigEventType>(events: RigEventBody[], type: T): Body<T>[] {
  return events.filter((e): e is Body<T> => e.type === type);
}

describe("contract: recorded adapter traffic (claude-agent-acp 0.99.1)", () => {
  // The 0.99.1 set: the scenario tests across the suite pin values from these recordings.
  for (const name of FIXTURE_NAMES) {
    test(`${name}: every recorded shape is recognised`, () => {
      const unrecognised = ofType(translateFixture(name), "unrecognised");
      expect(unrecognised.map((u) => `${u.source}: ${u.reason}`)).toEqual([]);
    });
  }

  test("normal-turn: agent text streams under one message id and the turn ends", () => {
    const events = translateFixture("normal-turn");
    const chunks = ofType(events, "message_chunk").filter((c) => c.role === "agent");
    expect(new Set(chunks.map((c) => c.messageId)).size).toBe(1);
    expect(chunks.map((c) => c.text).join("")).toContain("BLUEFIN");
    expect(ofType(events, "turn_end").at(-1)?.stopReason).toBe("end_turn");
    const ready = ofType(events, "session_ready")[0];
    expect(ready?.modeId).toBe("auto");
    expect(ready?.configOptions.map((o) => o.id)).toContain("model");
    expect(ofType(events, "commands")[0]?.commands.map((c) => c.name)).toContain("compact");
    expect(ofType(events, "auth_status")[0]?.kind).toBe("account");
  });

  test("normal-turn: usage reports model and cost", () => {
    const usage = ofType(translateFixture("normal-turn"), "usage");
    expect(usage[0]?.size).toBe(1_000_000);
    expect(usage[0]?.model).toBe("claude-opus-5-5");
    expect(usage.some((u) => u.cost?.currency === "USD")).toBe(true);
  });

  test("subagents: native child session linked to the parent", () => {
    const events = translateFixture("subagents");
    const sub = ofType(events, "subagent");
    expect(sub[0]).toMatchObject({
      childSessionId: "a8050d1e521f02b69",
      title: "Find getToken callers",
      agentType: "Explore",
      state: "running",
    });
    expect(sub.at(-1)).toMatchObject({ state: "idle", stopReason: "end_turn" });
    const childTools = ofType(events, "tool_call").filter(
      (t) => t.sessionId === "a8050d1e521f02b69",
    );
    expect(childTools.length).toBeGreaterThan(0);
    expect(childTools.every((t) => t.parentToolUseId === "toolu_014khDjaFwGD8rm7zxMR7Zo7")).toBe(
      true,
    );
    expect(childTools.map((t) => t.toolName)).toContain("Bash");
    const handBack = ofType(events, "session_message");
    expect(handBack.length).toBeGreaterThan(0);
    expect(handBack[0]?.text).toContain("getToken");
  });

  test("question: single select with an Other field", () => {
    const [q] = ofType(translateFixture("question"), "question");
    expect(q?.message).toBe("Should getToken be renamed to readToken?");
    expect(q?.questions).toEqual([
      {
        fieldId: "question_0",
        header: "Rename",
        text: "Should getToken be renamed to readToken?",
        multiSelect: false,
        choices: [
          { value: "Yes", label: "Yes", description: "Rename getToken to readToken." },
          { value: "No", label: "No", description: "Keep the name getToken." },
        ],
        customFieldId: "question_0_custom",
      },
    ]);
  });

  test("question-multiselect: array question", () => {
    const [q] = ofType(translateFixture("question-multiselect"), "question");
    expect(q?.questions[0]?.multiSelect).toBe(true);
    expect(q?.questions[0]?.choices.map((c) => c.value)).toEqual([
      "useAuth.ts",
      "client.ts",
      "store.ts",
    ]);
  });

  test("plan-and-permissions: plan approval and ordinary permission are told apart", () => {
    const events = translateFixture("plan-and-permissions");
    const perms = ofType(events, "permission_request");
    const plan = perms.find((p) => p.isPlanApproval);
    expect(plan?.title).toBe("Approve Plan");
    expect(plan?.options.map((o) => o.optionId)).toEqual([
      "exit-plan-default",
      "exit-plan-clear-auto",
      "exit-plan-auto",
      "exit-plan-bypass",
      "reject",
    ]);
    expect(plan?.content[0]).toMatchObject({ type: "text" });
    const ordinary = perms.find((p) => !p.isPlanApproval);
    expect(ordinary?.toolName).toBe("mcp__plugin_example_code__Edit");
    expect(ofType(events, "mode").map((m) => m.modeId)).toContain("plan");
  });

  test("compact: compaction figures come out of the compact tool call", () => {
    const [c] = ofType(translateFixture("compact"), "compaction");
    expect(c).toMatchObject({
      trigger: "manual",
      preTokens: 47115,
      postTokens: 14284,
      durationMs: 14241,
    });
  });

  test("cancel: turn ends cancelled", () => {
    expect(ofType(translateFixture("cancel"), "turn_end").at(-1)?.stopReason).toBe("cancelled");
  });

  test("resume-replay: the user prompt is replayed as a user chunk", () => {
    const user = ofType(translateFixture("resume-replay"), "message_chunk").filter(
      (c) => c.role === "user",
    );
    expect(user[0]?.text).toContain("getToken");
  });

  test("thought chunks keep their role", () => {
    const all = FIXTURE_NAMES.flatMap((n) => ofType(translateFixture(n), "message_chunk"));
    expect(all.some((c) => c.role === "thought")).toBe(true);
  });
});

describe("contract: recorded adapter traffic (claude-agent-acp 0.116.0)", () => {
  for (const name of ADAPTER_0116_FIXTURES) {
    test(`${name}: recorded by 0.116.0, and every shape is recognised`, () => {
      const init = loadFixture(name).find((r) => r.kind === "initialize")?.data as {
        agentInfo?: { version?: string };
      };
      expect(init.agentInfo?.version).toBe("0.116.0");
      const unrecognised = ofType(translateFixture(name), "unrecognised");
      expect(unrecognised.map((u) => `${u.source}: ${u.reason}`)).toEqual([]);
    });
  }

  test("each scenario still produces what Rig reads from it", () => {
    const turn = translateFixture("adapter-0116-turn");
    expect(
      ofType(turn, "message_chunk")
        .map((c) => c.text)
        .join(""),
    ).toContain("BLUEFIN");
    expect(ofType(turn, "turn_end").at(-1)?.stopReason).toBe("end_turn");
    expect(ofType(turn, "auth_status")[0]?.kind).toBe("account");
    expect(ofType(translateFixture("adapter-0116-tools"), "tool_call").length).toBeGreaterThan(0);
    expect(ofType(translateFixture("adapter-0116-question"), "question")).toHaveLength(1);
    expect(ofType(translateFixture("adapter-0116-subagent"), "subagent").length).toBeGreaterThan(0);
    const replay = ofType(translateFixture("adapter-0116-load"), "message_chunk");
    expect(replay.some((c) => c.role === "user")).toBe(true);
  });

  test("adapter-0116-load: session/list passes the schema", () => {
    const list = loadFixture("adapter-0116-load").find((r) => r.kind === "list")?.data;
    expect(sessionListSchema.safeParse(list).success).toBe(true);
  });
});
