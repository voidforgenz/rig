import { describe, expect, test } from "bun:test";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { CLIENT_CAPABILITIES } from "../../../src/acp/client.ts";
import {
  createSessionController,
  FAILURE_COPY,
  type SessionController,
} from "../../../src/session/controller.ts";
import { ASSUMPTION_INSTRUCTION } from "../../../src/state/assumptions.ts";
import { createEventLog, type EventLog } from "../../../src/state/event-log.ts";
import type { EventOf, RigEvent, RigEventType } from "../../../src/state/events.ts";
import { REACTION_INSTRUCTION } from "../../../src/state/reactions.ts";
import { STAGE_INSTRUCTION } from "../../../src/state/stages.ts";
import { OUTCOME_INSTRUCTION } from "../../../src/state/your-move.ts";
import {
  FAKE_SESSION,
  FakeAgent,
  type FakeScript,
  fakeFromFixture,
} from "../../support/fake-agent.ts";

function setup(fake: FakeAgent) {
  const log = createEventLog();
  const controller = createSessionController({
    log,
    launch: fake.launch,
    cwd: "/repo",
    cancelTimeoutMs: 200,
  });
  return { log, controller, fake };
}

function ofType<T extends RigEventType>(log: EventLog, type: T): EventOf<T>[] {
  return log.all().filter((e): e is EventOf<T> => e.type === type);
}

/** Answers every permission with its first option, the way a test "user" would. */
function autoApprove(log: EventLog, controller: SessionController): void {
  log.subscribe((batch) => {
    for (const e of batch) {
      if (e.type === "permission_request") {
        const first = e.options[0];
        if (first) queueMicrotask(() => controller.respondPermission(e.toolCallId, first.optionId));
      }
    }
  });
}

function waitFor(log: EventLog, check: (e: RigEvent) => boolean): Promise<RigEvent> {
  const found = log.all().find(check);
  if (found) return Promise.resolve(found);
  return new Promise((resolve) => {
    const off = log.subscribe((batch) => {
      const hit = batch.find(check);
      if (hit) {
        off();
        resolve(hit);
      }
    });
  });
}

describe("the default model on a new session", () => {
  const modelOption = (currentValue: string) => ({
    id: "model",
    name: "Model",
    type: "select",
    currentValue,
    options: [
      { value: "opus", name: "Opus 5.5" },
      { value: "fable", name: "Fable 5.1" },
    ],
  });
  const start = async (script: FakeScript, defaultModel = "opus") => {
    const fake = new FakeAgent(script);
    const log = createEventLog();
    const warnings: string[] = [];
    const controller = createSessionController({
      log,
      launch: fake.launch,
      cwd: "/repo",
      defaultModel,
      onWarn: (message) => warnings.push(message),
    });
    return { fake, log, controller, warnings };
  };
  const fresh = (currentValue: string): FakeScript => ({
    newSession: {
      response: { sessionId: FAKE_SESSION, configOptions: [modelOption(currentValue)] },
    },
  });

  test("a session on another model is switched, and the new value reaches the log", async () => {
    const { fake, log, controller, warnings } = await start(fresh("fable"));
    await controller.start();
    expect(fake.configRequests).toEqual([
      { sessionId: FAKE_SESSION, configId: "model", value: "opus" },
    ]);
    expect(ofType(log, "config_options").at(-1)?.configOptions[0]?.currentValue).toBe("opus");
    expect(controller.status).toBe("ready");
    expect(warnings).toEqual([]);
  });

  test("a session already on it sends nothing", async () => {
    const { fake, controller } = await start(fresh("opus"));
    await controller.start();
    expect(fake.configRequests).toEqual([]);
  });

  test("a session with no model option sends nothing and does not warn", async () => {
    const { fake, controller, warnings } = await start({});
    await controller.start();
    expect(fake.configRequests).toEqual([]);
    expect(warnings).toEqual([]);
  });

  test("a model the session does not offer warns once and leaves it usable", async () => {
    const { fake, controller, warnings } = await start(fresh("fable"), "gpt");
    await controller.start();
    expect(fake.configRequests).toEqual([]);
    expect(warnings).toEqual(['model "gpt" is not offered here; staying on fable']);
    expect(controller.status).toBe("ready");
  });

  test("an adapter that dies during the switch is a failed start, not a ready session", async () => {
    const { controller } = await start({
      ...fresh("fable"),
      exitOnConfig: { code: 1, signal: null },
    });
    await controller.start();
    expect(controller.status).toBe("failed");
  });

  test("a resumed session with no saved model goes back to claude.model, over the adapter's pin", async () => {
    const { fake, controller } = await start({
      loadSession: { response: { configOptions: [modelOption("fable")] } },
    });
    await controller.start({ resumeSessionId: "old" });
    expect(fake.configRequests).toEqual([{ sessionId: "old", configId: "model", value: "opus" }]);
    expect(controller.model).toBe("opus");
  });

  test("a resumed session goes back to the model the tab saved", async () => {
    const { fake, controller } = await start({
      loadSession: { response: { configOptions: [modelOption("opus")] } },
    });
    await controller.start({ resumeSessionId: "old", model: "fable" });
    expect(fake.configRequests).toEqual([{ sessionId: "old", configId: "model", value: "fable" }]);
  });

  test("a relaunch keeps the model picked mid-session", async () => {
    const { fake, controller } = await start({
      ...fresh("opus"),
      loadSession: { response: { configOptions: [modelOption("opus")] } },
    });
    await controller.start();
    await controller.setConfigOption("model", "fable");
    expect(controller.model).toBe("fable");
    await controller.prompt("hi");
    await controller.relaunch();
    expect(fake.configRequests.at(-1)).toEqual({
      sessionId: FAKE_SESSION,
      configId: "model",
      value: "fable",
    });
    expect(controller.model).toBe("fable");
  });
});

describe("local model no progress", () => {
  const hung = () =>
    new FakeAgent({
      turns: [{ steps: [{ kind: "pause" }] }, { steps: [] }],
      ignoreCancel: true,
    });

  test("a hung turn becomes a retryable failure and the adapter is stopped", async () => {
    const { log, controller, fake } = setup(hung());
    await controller.start();
    const turn = controller.prompt("do it");
    await waitFor(log, (e) => e.type === "user_prompt");
    await controller.abortHungTurn("Local model stopped responding after 120s.");
    await turn;
    expect(ofType(log, "failure")).toMatchObject([
      {
        kind: "local_no_progress",
        message: "Local model stopped responding after 120s.",
        recovery: "retry",
      },
    ]);
    expect(controller.status).toBe("failed");
    expect(fake.terminations).toBe(1);
  });

  test("stopping the adapter that way isn't also reported as a crash", async () => {
    const { log, controller } = setup(hung());
    await controller.start();
    const turn = controller.prompt("do it");
    await waitFor(log, (e) => e.type === "user_prompt");
    await controller.abortHungTurn("x");
    await turn;
    await Bun.sleep(5);
    expect(ofType(log, "failure").map((f) => f.kind)).toEqual(["local_no_progress"]);
  });

  test("relaunch resumes the session and resends the prompt that hung", async () => {
    const { log, controller, fake } = setup(hung());
    await controller.start();
    const turn = controller.prompt("do it");
    await Bun.sleep(5); // the first prompt reaches the agent
    await controller.abortHungTurn("x");
    await turn;
    await controller.relaunch();
    await Bun.sleep(5);
    expect(fake.loadParams).toMatchObject([{ sessionId: FAKE_SESSION }]);
    expect(fake.prompts).toHaveLength(2);
    expect(fake.prompts[1]).toMatchObject({ prompt: [{ type: "text", text: "do it" }] });
    expect(ofType(log, "user_prompt").map((e) => e.text)).toEqual(["do it", "do it"]);
  });

  test("an ordinary relaunch resends nothing", async () => {
    const fake = new FakeAgent({ turns: [{ steps: [] }] });
    const { controller } = setup(fake);
    await controller.start();
    await controller.prompt("fine");
    fake.crash();
    await Bun.sleep(5);
    await controller.relaunch();
    await Bun.sleep(5);
    expect(fake.prompts).toHaveLength(1);
  });

  test("with no turn running there is nothing to abort", async () => {
    const { log, controller, fake } = setup(new FakeAgent());
    await controller.start();
    await controller.abortHungTurn("x");
    expect(ofType(log, "failure")).toEqual([]);
    expect(fake.terminations).toBe(0);
    expect(controller.status).toBe("ready");
  });

  test("a pending permission is answered cancelled when the turn is aborted", async () => {
    const fake = new FakeAgent({
      turns: [
        {
          steps: [
            {
              kind: "permission",
              data: {
                sessionId: FAKE_SESSION,
                toolCall: { toolCallId: "t", title: "x" },
                options: [{ optionId: "a", name: "A", kind: "allow_once" }],
              },
            },
          ],
        },
      ],
    });
    const { log, controller } = setup(fake);
    await controller.start();
    const turn = controller.prompt("go");
    await waitFor(log, (e) => e.type === "permission_request");
    await controller.abortHungTurn("x");
    await turn;
    expect(ofType(log, "permission_outcome")).toMatchObject([{ toolCallId: "t" }]);
    expect(ofType(log, "permission_outcome")[0]?.optionId).toBeUndefined();
  });
});

describe("relaunch without a prompt", () => {
  test("a session with no prompt has nothing to resume: it starts fresh, with no failure row", async () => {
    const { log, controller, fake } = setup(new FakeAgent());
    await controller.start();
    await controller.relaunch();
    expect(fake.loadParams).toEqual([]);
    expect(fake.newParams).toHaveLength(2);
    expect(ofType(log, "failure")).toEqual([]);
    expect(controller.status).toBe("ready");
  });

  test("after a prompt it resumes", async () => {
    const { controller, fake } = setup(new FakeAgent({ turns: [{ steps: [] }] }));
    await controller.start();
    await controller.prompt("hi");
    await controller.relaunch();
    expect(fake.loadParams).toMatchObject([{ sessionId: FAKE_SESSION }]);
  });

  test("a resumed session resumes again, prompt or not", async () => {
    const { controller, fake } = setup(new FakeAgent());
    await controller.start({ resumeSessionId: "old" });
    await controller.relaunch();
    expect(fake.loadParams).toMatchObject([{ sessionId: "old" }, { sessionId: "old" }]);
  });

  test("relaunching a live session isn't reported as the adapter stopping", async () => {
    const { log, controller } = setup(new FakeAgent());
    await controller.start();
    await controller.relaunch();
    await Bun.sleep(5);
    expect(ofType(log, "failure").map((f) => f.kind)).toEqual([]);
  });
});

describe("Claude login status", () => {
  const notLoggedIn = {
    kind: "notify" as const,
    method: "_auth/status_update",
    params: { authStatus: { kind: "none", label: "Not logged in" } },
  };
  const script = { newSession: { steps: [notLoggedIn] } };

  test("the default profile reports it", async () => {
    const { log, controller } = setup(new FakeAgent(script));
    await controller.start();
    await Bun.sleep(5);
    expect(ofType(log, "failure").map((f) => f.kind)).toEqual(["login_required"]);
  });

  test("a backend that needs no Claude login ignores it", async () => {
    const log = createEventLog();
    const fake = new FakeAgent(script);
    const controller = createSessionController({
      log,
      launch: fake.launch,
      cwd: "/repo",
      needsClaudeLogin: false,
    });
    await controller.start();
    await Bun.sleep(5);
    expect(ofType(log, "failure")).toEqual([]);
    expect(controller.status).toBe("ready");
  });
});

describe("preflight", () => {
  test("a failing check becomes a retry row and no adapter starts; retry checks again", async () => {
    const log = createEventLog();
    const fake = new FakeAgent();
    let problem: string | undefined = "Local profile isn't set up.";
    const controller = createSessionController({
      log,
      launch: fake.launch,
      cwd: "/repo",
      preflight: () => problem,
    });
    await controller.start();
    expect(fake.launches).toBe(0);
    expect(controller.status).toBe("failed");
    expect(ofType(log, "failure")).toMatchObject([
      { kind: "start_failed", message: "Local profile isn't set up.", recovery: "retry" },
    ]);
    problem = undefined;
    await controller.relaunch();
    expect(fake.launches).toBe(1);
    expect(controller.status).toBe("ready");
  });
});

describe("system prompt append", () => {
  test("new sessions ask the agent to state assumptions", async () => {
    const { controller, fake } = setup(new FakeAgent());
    await controller.start();
    expect(fake.newParams[0]).toMatchObject({
      _meta: {
        systemPrompt: {
          append: `${ASSUMPTION_INSTRUCTION}\n\n${OUTCOME_INSTRUCTION}\n\n${STAGE_INSTRUCTION}\n\n${REACTION_INSTRUCTION}`,
        },
      },
    });
  });

  test("resumed sessions ask too", async () => {
    const { controller, fake } = setup(fakeFromFixture("resume-replay"));
    await controller.start({ resumeSessionId: "aded52b9-5696-44b3-bb41-a60ef0953493" });
    expect(fake.loadParams[0]).toMatchObject({
      _meta: {
        systemPrompt: {
          append: `${ASSUMPTION_INSTRUCTION}\n\n${OUTCOME_INSTRUCTION}\n\n${STAGE_INSTRUCTION}\n\n${REACTION_INSTRUCTION}`,
        },
      },
    });
  });

  const withExtra = (fake: FakeAgent, extra: () => string) =>
    createSessionController({
      log: createEventLog(),
      launch: fake.launch,
      cwd: "/repo",
      systemAppend: extra,
    });

  test("extra text (project notes) follows the instruction on new sessions", async () => {
    const fake = new FakeAgent();
    await withExtra(fake, () => "Project notes: /n.md").start();
    expect(fake.newParams[0]).toMatchObject({
      _meta: {
        systemPrompt: {
          append: `${ASSUMPTION_INSTRUCTION}\n\n${OUTCOME_INSTRUCTION}\n\n${STAGE_INSTRUCTION}\n\n${REACTION_INSTRUCTION}\n\nProject notes: /n.md`,
        },
      },
    });
  });

  test("resumed sessions get the extra text too", async () => {
    const fake = fakeFromFixture("resume-replay");
    await withExtra(fake, () => "notes").start({
      resumeSessionId: "aded52b9-5696-44b3-bb41-a60ef0953493",
    });
    expect(fake.loadParams[0]).toMatchObject({
      _meta: {
        systemPrompt: {
          append: `${ASSUMPTION_INSTRUCTION}\n\n${OUTCOME_INSTRUCTION}\n\n${STAGE_INSTRUCTION}\n\n${REACTION_INSTRUCTION}\n\nnotes`,
        },
      },
    });
  });

  test("plugin dirs reach session/new and session/load; none means no options", async () => {
    const plugins = [{ type: "local", path: "/home/.rig/bundled/abc" }];
    const fresh = new FakeAgent();
    await createSessionController({
      log: createEventLog(),
      launch: fresh.launch,
      cwd: "/repo",
      pluginDirs: () => ["/home/.rig/bundled/abc"],
    }).start();
    expect((fresh.newParams[0] as { _meta: unknown })._meta).toMatchObject({
      claudeCode: { options: { plugins } },
    });

    const resumed = fakeFromFixture("resume-replay");
    await createSessionController({
      log: createEventLog(),
      launch: resumed.launch,
      cwd: "/repo",
      pluginDirs: () => ["/home/.rig/bundled/abc"],
    }).start({ resumeSessionId: "aded52b9-5696-44b3-bb41-a60ef0953493" });
    expect((resumed.loadParams[0] as { _meta: unknown })._meta).toMatchObject({
      claudeCode: { options: { plugins } },
    });

    const plain = new FakeAgent();
    await setup(plain).controller.start();
    const { claudeCode } = (plain.newParams[0] as { _meta: { claudeCode: object } })._meta;
    expect(claudeCode).not.toHaveProperty("options");
  });

  test("the extra text is read again at every start, so a relaunch gets current notes", async () => {
    const fake = new FakeAgent();
    let notes = "before";
    const controller = withExtra(fake, () => notes);
    await controller.start();
    notes = "after";
    await controller.relaunch();
    const appends = [...fake.newParams, ...fake.loadParams].map(
      (p) => (p as { _meta: { systemPrompt: { append: string } } })._meta.systemPrompt.append,
    );
    expect(appends.at(0)).toEndWith("before");
    expect(appends.at(-1)).toEndWith("after");
  });
});

describe("session listing", () => {
  test("lists the project's sessions through the live adapter", async () => {
    const { controller, fake } = setup(fakeFromFixture("session-list"));
    await controller.start();
    const sessions = await controller.listSessions();
    expect(sessions).toHaveLength(5);
    expect(fake.listParams).toEqual([{ cwd: "/repo" }]);
  });

  test("asked while the session starts, it waits and then lists", async () => {
    const fake = fakeFromFixture("session-list", { newSession: { steps: [{ kind: "pause" }] } });
    const { controller } = setup(fake);
    const started = controller.start();
    await Bun.sleep(5);
    expect(controller.status).toBe("starting");
    const listed = controller.listSessions();
    fake.release();
    await started;
    expect(await listed).toHaveLength(5);
  });

  test("asked while a start fails, it reports the failed session", async () => {
    const fake = new FakeAgent({ newSession: { error: RequestError.internalError() } });
    const { controller } = setup(fake);
    const started = controller.start();
    const listed = controller.listSessions();
    await started;
    await expect(listed).rejects.toThrow("failed");
  });

  test("refuses before the session is live", async () => {
    const { controller } = setup(new FakeAgent());
    await expect(controller.listSessions()).rejects.toThrow("idle");
  });
});

const pausedTurn = (before: FakeScript["turns"] = []): FakeScript => ({
  turns: [
    ...before,
    {
      steps: [
        {
          kind: "update",
          data: {
            sessionId: FAKE_SESSION,
            update: {
              sessionUpdate: "agent_message_chunk",
              messageId: "m1",
              content: { type: "text", text: "working" },
            },
          },
        },
        { kind: "pause" },
      ],
    },
  ],
});

describe("session controller: happy paths", () => {
  test("start declares capabilities, creates the session and reports ready", async () => {
    const { log, controller, fake } = setup(fakeFromFixture("normal-turn"));
    await controller.start();
    expect(controller.status).toBe("ready");
    expect(controller.sessionId).toBe("5e73280d-390d-4c6f-96a2-5c20eb22dc6a");
    expect(fake.initializeParams[0]).toMatchObject({ clientCapabilities: CLIENT_CAPABILITIES });
    expect(fake.newParams[0]).toMatchObject({ cwd: "/repo", mcpServers: [] });
    expect(ofType(log, "session_ready")[0]?.modeId).toBe("auto");
  });

  test("prompt streams the recorded turn into the log and ends it", async () => {
    const { log, controller, fake } = setup(fakeFromFixture("normal-turn"));
    await controller.start();
    await controller.prompt("What is the project codename?");
    expect(fake.prompts[0]).toMatchObject({
      prompt: [{ type: "text", text: "What is the project codename?" }],
    });
    expect(ofType(log, "user_prompt")[0]?.text).toBe("What is the project codename?");
    const text = ofType(log, "message_chunk")
      .map((c) => c.text)
      .join("");
    expect(text).toContain("BLUEFIN");
    expect(ofType(log, "turn_end").at(-1)?.stopReason).toBe("end_turn");
    expect(ofType(log, "unrecognised")).toEqual([]);
    expect(controller.status).toBe("ready");
  });

  test("permissions wait for the user and send the chosen option back", async () => {
    const { log, controller, fake } = setup(fakeFromFixture("plan-and-permissions"));
    autoApprove(log, controller);
    await controller.start();
    for (let i = 0; i < 3; i++) await controller.prompt(`turn ${i}`);
    const requests = ofType(log, "permission_request");
    expect(requests.length).toBe(2);
    expect(fake.permissionResponses).toEqual(
      requests.map((r) => ({ outcome: { outcome: "selected", optionId: r.options[0]?.optionId } })),
    );
    expect(ofType(log, "permission_outcome").map((o) => o.optionId)).toEqual(
      requests.map((r) => r.options[0]?.optionId),
    );
  });

  test("a question answer goes back as form content", async () => {
    const { log, controller, fake } = setup(fakeFromFixture("question"));
    log.subscribe((batch) => {
      for (const e of batch) {
        if (e.type === "question") {
          queueMicrotask(() =>
            controller.answerQuestion(e.toolCallId, {
              action: "accept",
              content: { question_0: "Yes" },
            }),
          );
        }
      }
    });
    await controller.start();
    await controller.prompt("ask me");
    expect(fake.elicitationResponses).toEqual([
      { action: "accept", content: { question_0: "Yes" } },
    ]);
    expect(ofType(log, "question_answer")[0]?.action).toBe("accept");
  });

  test("set config option logs the updated options", async () => {
    const { log, controller, fake } = setup(new FakeAgent());
    await controller.start();
    await controller.setConfigOption("mode", "plan");
    expect(fake.configRequests[0]).toEqual({
      sessionId: FAKE_SESSION,
      configId: "mode",
      value: "plan",
    });
    expect(ofType(log, "config_options")[0]?.configOptions[0]).toMatchObject({
      id: "mode",
      currentValue: "plan",
    });
  });

  test("subagent fixture runs end to end with no unrecognised traffic", async () => {
    const { log, controller } = setup(fakeFromFixture("subagents"));
    await controller.start();
    await controller.prompt("find callers");
    expect(ofType(log, "subagent").length).toBe(2);
    expect(ofType(log, "unrecognised")).toEqual([]);
  });
});

describe("session controller: cancel and safety", () => {
  test("cancel sends session/cancel and the turn ends cancelled", async () => {
    const { log, controller, fake } = setup(new FakeAgent(pausedTurn()));
    await controller.start();
    const turn = controller.prompt("long job");
    await waitFor(log, (e) => e.type === "message_chunk");
    expect(controller.status).toBe("running");
    await controller.cancel();
    await turn;
    expect(fake.cancels).toEqual([{ sessionId: FAKE_SESSION }]);
    expect(ofType(log, "turn_end").at(-1)?.stopReason).toBe("cancelled");
    expect(controller.status).toBe("ready");
  });

  test("cancel answers a pending permission 'cancelled', never approved", async () => {
    const fake = new FakeAgent({
      turns: [
        {
          steps: [
            {
              kind: "permission",
              data: {
                sessionId: FAKE_SESSION,
                toolCall: { toolCallId: "t1", title: "rm -rf /", kind: "execute" },
                options: [{ optionId: "allow-once", name: "Yes", kind: "allow_once" }],
              },
            },
          ],
        },
      ],
    });
    const { log, controller } = setup(fake);
    await controller.start();
    const turn = controller.prompt("go");
    await waitFor(log, (e) => e.type === "permission_request");
    await controller.cancel();
    await turn;
    expect(fake.permissionResponses).toEqual([{ outcome: { outcome: "cancelled" } }]);
    expect(ofType(log, "permission_outcome")).toMatchObject([{ toolCallId: "t1" }]);
    expect(ofType(log, "permission_outcome")[0]).not.toHaveProperty("optionId");
  });

  test("an unparseable permission request is refused and shown, never approved", async () => {
    const fake = new FakeAgent({
      turns: [
        {
          steps: [
            {
              kind: "permission",
              data: { sessionId: FAKE_SESSION, toolCall: { toolCallId: "t1" }, options: "??" },
            },
          ],
        },
      ],
    });
    const { log, controller } = setup(fake);
    await controller.start();
    await controller.prompt("go");
    expect(fake.permissionResponses).toEqual([{ outcome: { outcome: "cancelled" } }]);
    expect(ofType(log, "unrecognised")[0]?.source).toBe("session/request_permission");
  });

  test("an unparseable question is answered 'cancel' and shown", async () => {
    const fake = new FakeAgent({
      turns: [
        {
          steps: [
            {
              kind: "elicitation",
              data: { sessionId: FAKE_SESSION, mode: "url", message: "open" },
            },
          ],
        },
      ],
    });
    const { log, controller } = setup(fake);
    await controller.start();
    await controller.prompt("go");
    expect(fake.elicitationResponses).toEqual([{ action: "cancel" }]);
    expect(ofType(log, "unrecognised")[0]?.source).toBe("elicitation/create");
  });

  test("an option id that was not offered is rejected", async () => {
    const fake = new FakeAgent({
      turns: [
        {
          steps: [
            {
              kind: "permission",
              data: {
                sessionId: FAKE_SESSION,
                toolCall: { toolCallId: "t1", title: "x" },
                options: [{ optionId: "reject", name: "No", kind: "reject_once" }],
              },
            },
          ],
        },
      ],
    });
    const { log, controller } = setup(fake);
    await controller.start();
    const turn = controller.prompt("go");
    await waitFor(log, (e) => e.type === "permission_request");
    expect(() => controller.respondPermission("t1", "allow-always")).toThrow(/not offered/);
    controller.respondPermission("t1", "reject");
    await turn;
    expect(fake.permissionResponses).toEqual([
      { outcome: { outcome: "selected", optionId: "reject" } },
    ]);
  });

  test("malformed updates show as unrecognised and the turn continues", async () => {
    const fake = new FakeAgent({
      turns: [
        {
          steps: [
            {
              kind: "update",
              data: { sessionId: FAKE_SESSION, update: { sessionUpdate: "mystery" } },
            },
          ],
        },
      ],
    });
    const { log, controller } = setup(fake);
    await controller.start();
    await controller.prompt("go");
    expect(ofType(log, "unrecognised")[0]?.source).toBe("session/update:mystery");
    expect(ofType(log, "turn_end")).toHaveLength(1);
  });
});

describe("session controller: images", () => {
  const shot = {
    id: "i1",
    name: "shot.png",
    mimeType: "image/png",
    width: 4,
    height: 3,
    data: "iVBORw0K",
  };
  const ref = { id: "i1", name: "shot.png", mimeType: "image/png", width: 4, height: 3 };

  test("images go out as image blocks before the text, and the event carries refs only", async () => {
    const { log, controller, fake } = setup(new FakeAgent());
    await controller.start();
    await controller.prompt("what is this", [shot]);
    expect(fake.prompts[0]).toMatchObject({
      prompt: [
        { type: "image", data: "iVBORw0K", mimeType: "image/png" },
        { type: "text", text: "what is this" },
      ],
    });
    expect(ofType(log, "user_prompt")[0]?.images).toEqual([ref]);
    expect(JSON.stringify(log.all())).not.toContain("iVBORw0K");
    expect(controller.attachments.get("i1")).toEqual(shot);
  });

  test("an image with no text sends no text block", async () => {
    const { controller, fake } = setup(new FakeAgent());
    await controller.start();
    await controller.prompt("", [shot]);
    expect(fake.prompts[0]).toMatchObject({
      prompt: [{ type: "image", data: "iVBORw0K", mimeType: "image/png" }],
    });
  });

  test("a prompt without images is unchanged", async () => {
    const { log, controller, fake } = setup(new FakeAgent());
    await controller.start();
    await controller.prompt("plain");
    expect(fake.prompts[0]).toMatchObject({ prompt: [{ type: "text", text: "plain" }] });
    expect("images" in (ofType(log, "user_prompt")[0] ?? {})).toBe(false);
  });

  test("a queued prompt keeps its images until it goes out", async () => {
    const { log, controller, fake } = setup(new FakeAgent());
    const started = controller.start();
    const sent = controller.prompt("later", [shot]);
    expect(ofType(log, "prompt_queued")[0]?.images).toEqual([ref]);
    await started;
    await sent;
    expect(fake.prompts[0]).toMatchObject({
      prompt: [
        { type: "image", data: "iVBORw0K", mimeType: "image/png" },
        { type: "text", text: "later" },
      ],
    });
    expect(ofType(log, "user_prompt")[0]?.images).toEqual([ref]);
  });

  test("a replayed image's bytes go to the store and only a ref is logged", async () => {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";
    const fake = new FakeAgent({
      loadSession: {
        replay: [
          {
            kind: "update",
            data: {
              sessionId: FAKE_SESSION,
              update: {
                sessionUpdate: "user_message_chunk",
                messageId: "m1",
                content: { type: "image", data: png, mimeType: "image/png" },
              },
            },
          },
        ],
      },
    });
    const { log, controller } = setup(fake);
    await controller.start({ resumeSessionId: FAKE_SESSION });
    const [logged] = ofType(log, "message_image");
    expect(logged).toMatchObject({
      sessionId: FAKE_SESSION,
      messageId: "m1",
      image: { name: "image", mimeType: "image/png", width: 1, height: 1 },
    });
    expect(controller.attachments.get(logged?.image.id ?? "")?.data).toBe(png);
    expect(log.all().some((e) => (e.type as string) === "image_chunk")).toBe(false);
    expect(JSON.stringify(log.all())).not.toContain(png);
  });

  test("relaunch after a hung turn resends its images too", async () => {
    const fake = new FakeAgent({
      turns: [{ steps: [{ kind: "pause" }] }, { steps: [] }],
      ignoreCancel: true,
    });
    const { controller } = setup(fake);
    await controller.start();
    const turn = controller.prompt("do it", [shot]);
    await Bun.sleep(5);
    await controller.abortHungTurn("x");
    await turn;
    await controller.relaunch();
    await Bun.sleep(5);
    expect(fake.prompts[1]).toMatchObject({
      prompt: [
        { type: "image", data: "iVBORw0K", mimeType: "image/png" },
        { type: "text", text: "do it" },
      ],
    });
  });
});

describe("session controller: prompts while starting", () => {
  test("are queued at once, then sent in order when the session is ready", async () => {
    const { log, controller, fake } = setup(new FakeAgent());
    const started = controller.start();
    const first = controller.prompt("one");
    const second = controller.prompt("two");
    const queued = ofType(log, "prompt_queued");
    expect(queued.map((e) => e.text)).toEqual(["one", "two"]);
    expect(fake.prompts).toEqual([]);

    await started;
    await Promise.all([first, second]);
    expect(ofType(log, "user_prompt").map((e) => [e.text, e.queuedSeq])).toEqual([
      ["one", queued[0]?.seq],
      ["two", queued[1]?.seq],
    ]);
    expect(fake.prompts).toHaveLength(2);
  });

  test("stay queued when the start fails, and go out after a successful retry", async () => {
    const fake = new FakeAgent({
      exitOnLaunch: { code: null, signal: null, error: "spawn bun ENOENT" },
    });
    const { log, controller } = setup(fake);
    const started = controller.start();
    const sent = controller.prompt("hello");
    await started;
    expect(ofType(log, "user_prompt")).toEqual([]);

    fake.script.exitOnLaunch = undefined;
    await controller.relaunch();
    await sent;
    expect(ofType(log, "user_prompt").map((e) => e.text)).toEqual(["hello"]);
    expect(fake.prompts).toHaveLength(1);
  });

  test("shutdown drops the queue", async () => {
    const { log, controller, fake } = setup(new FakeAgent());
    const started = controller.start();
    const sent = controller.prompt("never");
    await controller.shutdown();
    await started;
    await sent;
    expect(ofType(log, "user_prompt")).toEqual([]);
    expect(fake.prompts).toEqual([]);
  });
});

describe("session controller: failure table", () => {
  test("adapter fails to start -> retryable banner with the reason", async () => {
    const fake = new FakeAgent({
      exitOnLaunch: { code: null, signal: null, error: "spawn bun ENOENT" },
    });
    const { log, controller } = setup(fake);
    await controller.start();
    expect(controller.status).toBe("failed");
    const [failure] = ofType(log, "failure");
    expect(failure).toMatchObject({ kind: "start_failed", recovery: "retry" });
    expect(failure?.message).toBe("Couldn't start Claude Code adapter: spawn bun ENOENT.");
    expect(failure?.detail).toContain("fake adapter log line");

    fake.script.exitOnLaunch = undefined;
    await controller.relaunch();
    expect(controller.status).toBe("ready");
  });

  test("initialize error -> start failed with the adapter's message", async () => {
    const fake = new FakeAgent({
      initialize: { error: RequestError.internalError(undefined, "bad version") },
    });
    const { log, controller } = setup(fake);
    await controller.start();
    expect(ofType(log, "failure")[0]?.message).toContain("bad version");
    expect(fake.terminations).toBe(1);
  });

  test("login missing -> one login banner, from authRequired and auth status together", async () => {
    const authNone = {
      kind: "notify" as const,
      method: "_auth/status_update",
      params: { authStatus: { kind: "none" } },
    };
    const fake = new FakeAgent({
      newSession: { error: RequestError.authRequired(), steps: [authNone, authNone] },
    });
    const { log, controller } = setup(fake);
    await controller.start();
    const failures = ofType(log, "failure");
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      kind: "login_required",
      message: FAILURE_COPY.loginRequired,
      recovery: "retry",
    });
    expect(controller.status).toBe("failed");
  });

  test("auth status 'none' alone raises the login banner once", async () => {
    const notify = {
      kind: "notify" as const,
      method: "_auth/status_update",
      params: { authStatus: { kind: "none" } },
    };
    const { log, controller } = setup(
      new FakeAgent({ turns: [{ steps: [notify, notify, notify] }] }),
    );
    await controller.start();
    await controller.prompt("x");
    expect(ofType(log, "failure").map((f) => f.kind)).toEqual(["login_required"]);
  });

  test("usage limit -> the adapter's message, and the tab stays usable", async () => {
    const limit = "You've hit your limit · resets 3pm (Asia/Tokyo)";
    const fake = new FakeAgent({
      turns: [{ steps: [], error: RequestError.internalError(undefined, limit) }, { steps: [] }],
    });
    const { log, controller } = setup(fake);
    await controller.start();
    await controller.prompt("x");
    expect(ofType(log, "failure")[0]).toMatchObject({ kind: "turn_failed", recovery: "none" });
    expect(ofType(log, "failure")[0]?.message).toContain(limit);
    expect(controller.status).toBe("ready");
    await controller.prompt("again");
    expect(ofType(log, "turn_end")).toHaveLength(1);
  });

  test("adapter crashes mid-turn -> 'Adapter stopped.', pending requests cancelled, restart resumes", async () => {
    const fake = new FakeAgent({
      ...pausedTurn(),
      loadSession: { response: {} },
    });
    const { log, controller } = setup(fake);
    await controller.start();
    const turn = controller.prompt("long job");
    await waitFor(log, (e) => e.type === "message_chunk");
    fake.crash({ code: 1, signal: null });
    await turn;
    await waitFor(log, (e) => e.type === "failure");
    const failures = ofType(log, "failure");
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      kind: "adapter_stopped",
      message: FAILURE_COPY.adapterStopped,
      recovery: "restart",
    });
    expect(failures[0]?.detail).toContain("exit code 1");
    expect(controller.status).toBe("stopped");

    await controller.relaunch();
    expect(controller.status).toBe("ready");
    expect(controller.sessionId).toBe(FAKE_SESSION);
    expect(fake.loadParams[0]).toMatchObject({
      sessionId: FAKE_SESSION,
      cwd: "/repo",
      mcpServers: [],
    });
    expect(ofType(log, "session_reset")).toHaveLength(1);
    expect(fake.launches).toBe(2);
  });

  test("resume replays the transcript under the original session id", async () => {
    const { log, controller } = setup(fakeFromFixture("resume-replay"));
    await controller.start({ resumeSessionId: "aded52b9-5696-44b3-bb41-a60ef0953493" });
    expect(controller.sessionId).toBe("aded52b9-5696-44b3-bb41-a60ef0953493");
    expect(ofType(log, "message_chunk").some((c) => c.role === "user")).toBe(true);
    expect(ofType(log, "session_ready")).toHaveLength(1);
    expect(ofType(log, "failure")).toEqual([]);
  });

  test("after a resume replay, saved Rig events are attached once the session is ready", async () => {
    const log = createEventLog();
    const seen: Array<{ sessionId: string; replayed: number }> = [];
    const controller = createSessionController({
      log,
      launch: fakeFromFixture("resume-replay").launch,
      cwd: "/repo",
      restore: (sessionId) => {
        seen.push({ sessionId, replayed: log.all().length });
        return [
          { type: "restored", sessionId, items: [], orphans: [], skipped: 1 },
          { type: "notice", message: "second" },
        ];
      },
    });
    await controller.start({ resumeSessionId: "aded52b9-5696-44b3-bb41-a60ef0953493" });
    const types = log.all().map((e) => e.type);
    expect(seen).toEqual([
      { sessionId: "aded52b9-5696-44b3-bb41-a60ef0953493", replayed: types.length - 2 },
    ]);
    expect(types.slice(-3)).toEqual(["session_ready", "restored", "notice"]);
  });

  test("a new session has nothing to restore", async () => {
    const log = createEventLog();
    let calls = 0;
    const controller = createSessionController({
      log,
      launch: new FakeAgent().launch,
      cwd: "/repo",
      restore: () => {
        calls++;
        return [];
      },
    });
    await controller.start();
    expect(calls).toBe(0);
  });

  test("resume fails -> a fresh session with a note", async () => {
    const fake = new FakeAgent({ loadSession: { error: RequestError.resourceNotFound("gone") } });
    const { log, controller } = setup(fake);
    await controller.start({ resumeSessionId: "gone" });
    expect(ofType(log, "failure")[0]).toMatchObject({
      kind: "resume_failed",
      message: FAILURE_COPY.resumeFailed,
    });
    expect(controller.sessionId).toBe(FAKE_SESSION);
    expect(controller.status).toBe("ready");
  });
});

describe("session controller: shutdown", () => {
  test("cancels a running turn, terminates the adapter, and reports no crash", async () => {
    const { log, controller, fake } = setup(new FakeAgent(pausedTurn()));
    await controller.start();
    const turn = controller.prompt("long job");
    await waitFor(log, (e) => e.type === "message_chunk");
    await controller.shutdown();
    await turn;
    expect(fake.cancels).toHaveLength(1);
    expect(fake.terminations).toBe(1);
    expect(controller.status).toBe("shut_down");
    expect(ofType(log, "failure")).toEqual([]);
  });

  test("is idempotent and safe before start", async () => {
    const { controller, fake } = setup(new FakeAgent());
    await Promise.all([controller.shutdown(), controller.shutdown()]);
    expect(fake.terminations).toBe(0);
    expect(controller.status).toBe("shut_down");
  });

  test("a turn that ignores cancel is cut off after the timeout", async () => {
    const { log, controller, fake } = setup(new FakeAgent({ ...pausedTurn(), ignoreCancel: true }));
    await controller.start();
    const turn = controller.prompt("long job");
    await waitFor(log, (e) => e.type === "message_chunk");
    const started = Date.now();
    await controller.shutdown();
    expect(Date.now() - started).toBeLessThan(1500);
    await turn;
    expect(fake.terminations).toBe(1);
    expect(controller.status).toBe("shut_down");
  });
});
