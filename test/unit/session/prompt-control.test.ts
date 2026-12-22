import { describe, expect, test } from "bun:test";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type { Attachment } from "../../../src/attach/load.ts";
import { createSessionController } from "../../../src/session/controller.ts";
import { createEventLog } from "../../../src/state/event-log.ts";
import { initialSessionInfo, reduceSessionInfo } from "../../../src/state/session-info.ts";
import { initialTranscript, reduceTranscript } from "../../../src/state/transcript.ts";
import { FAKE_SESSION, FakeAgent, type FakeScript, type Step } from "../../support/fake-agent.ts";

const pause: Step = { kind: "pause" };
const settle = () => Bun.sleep(5);
const image = {
  id: "i1",
  name: "a.png",
  mimeType: "image/png",
  data: "AA==",
  width: 1,
  height: 1,
} as unknown as Attachment;

function make(script: FakeScript) {
  const fake = new FakeAgent({ folds: true, ...script });
  const log = createEventLog();
  const controller = createSessionController({ log, launch: fake.launch, cwd: "/repo" });
  const transcript = () => log.all().reduce(reduceTranscript, initialTranscript(FAKE_SESSION));
  const busy = () => log.all().reduce(reduceSessionInfo, initialSessionInfo(FAKE_SESSION)).busy;
  /** Your rows, `*` on the ones read. */
  const rows = () => {
    const tr = transcript();
    return tr.items.flatMap((i) =>
      i.kind === "user" ? [`${i.text}${tr.times[i.key]?.readAt ? "*" : ""}`] : [],
    );
  };
  const keyOf = (text: string) =>
    transcript().items.find((i) => i.kind === "user" && i.text === text)?.key ?? "";
  const ends = () =>
    log
      .all()
      .flatMap((e) =>
        e.type === "turn_end" || e.type === "prompt_end" ? [`${e.type}:${e.stopReason}`] : [],
      );
  return { fake, log, controller, transcript, busy, rows, keyOf, ends };
}

/** A session at work on "work", paused. */
async function working(script: FakeScript = {}) {
  const s = make({ turns: [{ steps: [pause, pause] }, { steps: [pause] }], ...script });
  await s.controller.start();
  const first = s.controller.prompt("work");
  await settle();
  return { ...s, first };
}

const none = { text: "", images: [] };

describe("taking back a message", () => {
  test("an unread one leaves the chat with its images, and the others stay", async () => {
    const s = await working();
    const second = s.controller.prompt("skip the docs", [image]);
    const third = s.controller.prompt("add a test");
    await settle();
    const back = await s.controller.takeBack(s.keyOf("skip the docs"));
    expect(back).toEqual({ text: "skip the docs", images: [image] });
    await second;
    expect(s.rows()).toEqual(["work*", "add a test"]);
    expect(s.transcript().unread.map((p) => p.text)).toEqual(["add a test"]);
    expect(s.ends()).toEqual([]);
    expect(s.busy()).toBe(true);
    s.fake.release();
    await s.first;
    await settle();
    expect(s.rows()).toEqual(["work*", "add a test*"]);
    s.fake.release();
    await third;
    expect(s.ends()).toEqual(["prompt_end:end_turn", "turn_end:end_turn"]);
  });

  test("a read one can't be, and nothing changes", async () => {
    const s = await working();
    expect(await s.controller.takeBack(s.keyOf("work"))).toBeUndefined();
    expect(await s.controller.takeBack("e999")).toBeUndefined();
    expect(s.rows()).toEqual(["work*"]);
    s.fake.release();
    await settle();
    s.fake.release();
    await s.first;
    expect(s.ends()).toEqual(["turn_end:end_turn"]);
  });

  test("a second click on the same one gets nothing", async () => {
    const s = await working();
    const second = s.controller.prompt("oops");
    await settle();
    const key = s.keyOf("oops");
    const both = await Promise.all([s.controller.takeBack(key), s.controller.takeBack(key)]);
    expect(both.map((b) => b?.text)).toEqual(["oops", undefined]);
    await second;
    expect(s.rows()).toEqual(["work*"]);
  });

  test("one still waiting for the session never goes out", async () => {
    const s = make({});
    const starting = s.controller.start();
    const queued = s.controller.prompt("too early");
    const kept = s.controller.prompt("keep me");
    expect((await s.controller.takeBack(s.keyOf("too early")))?.text).toBe("too early");
    await queued;
    await starting;
    await kept;
    expect(s.rows()).toEqual(["keep me*"]);
    expect(s.fake.prompts).toHaveLength(1);
  });

  test("one that waited for the session, then for the turn, still can be", async () => {
    const s = make({ turns: [{ steps: [pause] }] });
    const starting = s.controller.start();
    void s.controller.prompt("work");
    const second = s.controller.prompt("skip the docs");
    await starting;
    await settle();
    expect((await s.controller.takeBack(s.keyOf("skip the docs")))?.text).toBe("skip the docs");
    await second;
    expect(s.rows()).toEqual(["work*"]);
  });
});

describe("sending now", () => {
  test("the unread messages and the draft are read at once, as one", async () => {
    const s = await working();
    void s.controller.prompt("skip the docs", [image]);
    void s.controller.prompt("add a test");
    await settle();
    const keys = ["skip the docs", "add a test"].map(s.keyOf);
    expect(await s.controller.sendNow(keys, { text: "and hurry", images: [] })).toBeUndefined();
    await settle();
    expect(s.rows()).toEqual(["work*", "skip the docs\n\nadd a test\n\nand hurry*"]);
    expect(s.fake.steers).toHaveLength(1);
    expect(s.ends()).toEqual([]);
    expect(s.busy()).toBe(true);
    s.fake.release();
    await s.first;
    expect(s.ends()).toEqual(["turn_end:end_turn"]);
    expect(s.busy()).toBe(false);
    expect(s.controller.status).toBe("ready");
  });

  test("with nothing unread and no draft, nothing is sent", async () => {
    const s = await working();
    await s.controller.sendNow([], none);
    expect(s.fake.steers).toEqual([]);
    expect(s.rows()).toEqual(["work*"]);
  });

  test("when the turn has ended, it goes as a prompt of its own", async () => {
    const s = await working();
    s.fake.release();
    await settle();
    s.fake.release();
    await s.first;
    await s.controller.sendNow([], { text: "one more", images: [] });
    await settle();
    expect(s.busy()).toBe(true);
    s.fake.release();
    await settle();
    expect(s.rows()).toEqual(["work*", "one more*"]);
    expect(s.ends()).toEqual(["turn_end:end_turn", "turn_end:end_turn"]);
  });

  test("when it fails, the text comes back and leaves the chat", async () => {
    const s = await working({ steerError: RequestError.internalError() });
    void s.controller.prompt("add a test");
    await settle();
    const back = await s.controller.sendNow([s.keyOf("add a test")], {
      text: "and hurry",
      images: [],
    });
    expect(back?.text).toBe("add a test\n\nand hurry");
    expect(s.rows()).toEqual(["work*"]);
  });
});
