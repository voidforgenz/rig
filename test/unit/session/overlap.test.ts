import { describe, expect, test } from "bun:test";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { draftReply } from "../../../src/app/tabs/fresh-start.ts";
import type { TabSession } from "../../../src/app/tabs/types.ts";
import { createSessionController } from "../../../src/session/controller.ts";
import { createEventLog } from "../../../src/state/event-log.ts";
import { initialSessionInfo, reduceSessionInfo } from "../../../src/state/session-info.ts";
import { initialTranscript, reduceTranscript } from "../../../src/state/transcript.ts";
import { FAKE_SESSION, FakeAgent, type FakeScript, type Step } from "../../support/fake-agent.ts";

const pause: Step = { kind: "pause" };
const say = (text: string): Step => ({
  kind: "update",
  data: {
    sessionId: FAKE_SESSION,
    update: {
      sessionUpdate: "agent_message_chunk",
      messageId: text,
      content: { type: "text", text },
    },
  },
});

async function start(script: FakeScript) {
  const fake = new FakeAgent({ folds: true, ...script });
  const log = createEventLog();
  const controller = createSessionController({ log, launch: fake.launch, cwd: "/repo" });
  await controller.start();
  const busy = () => log.all().reduce(reduceSessionInfo, initialSessionInfo(FAKE_SESSION)).busy;
  const ends = () =>
    log
      .all()
      .flatMap((e) =>
        e.type === "turn_end" || e.type === "prompt_end" ? [`${e.type}:${e.stopReason}`] : [],
      );
  return { fake, log, controller, busy, ends };
}

/** Lets the fake reach its next pause. */
const settle = () => Bun.sleep(5);

describe("prompts sent while Claude works", () => {
  test("the turn ends once, when the last open prompt does", async () => {
    const s = await start({ turns: [{ steps: [pause, say("one"), pause, say("two")] }] });
    const first = s.controller.prompt("work");
    await settle();
    const second = s.controller.prompt("also this");
    const third = s.controller.prompt("and this");
    await settle();
    s.fake.release();
    await Promise.all([first, second]);
    await settle();
    expect(s.ends()).toEqual(["prompt_end:end_turn", "prompt_end:end_turn"]);
    expect(s.busy()).toBe(true);
    expect(s.controller.status).toBe("running");
    s.fake.release();
    await third;
    expect(s.ends().at(-1)).toBe("turn_end:end_turn");
    expect(s.ends()).toHaveLength(3);
    expect(s.busy()).toBe(false);
    expect(s.controller.status).toBe("ready");
  });

  test("a prompt answered on its own keeps the turn open too", async () => {
    const s = await start({ turns: [{ steps: [pause] }, { steps: [pause, say("later")] }] });
    const first = s.controller.prompt("work");
    await settle();
    const second = s.controller.prompt("next");
    s.fake.release();
    await first;
    await settle();
    expect(s.ends()).toEqual(["prompt_end:end_turn"]);
    expect(s.busy()).toBe(true);
    s.fake.release();
    await second;
    expect(s.ends()).toEqual(["prompt_end:end_turn", "turn_end:end_turn"]);
  });

  test("Esc with several open stops the turn once", async () => {
    const s = await start({ turns: [{ steps: [pause, say("never")] }] });
    const first = s.controller.prompt("work");
    await settle();
    const second = s.controller.prompt("also this");
    await settle();
    await s.controller.cancel();
    await Promise.all([first, second]);
    expect(s.ends()).toEqual(["prompt_end:cancelled", "turn_end:cancelled"]);
    expect(s.busy()).toBe(false);
  });

  test("a failed prompt leaves Rig busy with the next one", async () => {
    const s = await start({
      turns: [
        { steps: [pause], error: RequestError.internalError({ details: "limit reached" }) },
        { steps: [pause] },
      ],
    });
    const first = s.controller.prompt("work");
    await settle();
    const second = s.controller.prompt("next");
    s.fake.release();
    await first;
    await settle();
    const failure = s.log.all().find((e) => e.type === "failure");
    expect(failure).toMatchObject({ kind: "turn_failed", turnGoesOn: true });
    expect(s.busy()).toBe(true);
    s.fake.release();
    await second;
    expect(s.ends()).toEqual(["turn_end:end_turn"]);
    expect(s.busy()).toBe(false);
  });

  test("one prompt alone ends as before", async () => {
    const s = await start({
      turns: [{ steps: [], error: RequestError.internalError({ details: "limit reached" }) }],
    });
    await s.controller.prompt("work");
    expect(s.log.all().find((e) => e.type === "failure")).not.toHaveProperty("turnGoesOn");
    expect(s.busy()).toBe(false);
    await s.controller.prompt("again");
    expect(s.ends()).toEqual(["turn_end:end_turn"]);
  });

  test("a message sent behind a starter-prompt draft leaves the draft whole", async () => {
    const s = await start({
      turns: [{ steps: [pause, say("The draft")] }, { steps: [pause] }],
    });
    const session = { log: s.log, controller: s.controller } as TabSession;
    const drafting = draftReply(session, "write it");
    await settle();
    s.fake.release();
    const behind = s.controller.prompt("next");
    expect(await drafting).toEqual({ draft: "The draft", complete: true });
    await settle();
    s.fake.release();
    await behind;
  });

  test("a mid-turn message is read, then gets its reaction, and the opening one doesn't", async () => {
    const s = await start({
      turns: [{ steps: [say("Reaction: 👍"), pause, say("done")] }],
      onFold: () => [say("Reaction: 👀")],
    });
    const first = s.controller.prompt("work");
    await settle();
    const second = s.controller.prompt("also this");
    await settle();
    const users = () => {
      const tr = s.log.all().reduce(reduceTranscript, initialTranscript(FAKE_SESSION));
      return tr.items.flatMap((i) =>
        i.kind === "user" ? [[i.reaction, tr.times[i.key]?.readAt !== undefined]] : [],
      );
    };
    expect(users()).toEqual([
      [undefined, true],
      [undefined, false],
    ]);
    s.fake.release();
    await Promise.all([first, second]);
    expect(users()).toEqual([
      [undefined, true],
      ["👀", true],
    ]);
  });
});
