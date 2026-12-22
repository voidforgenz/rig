import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../src/state/events.ts";
import { mountApp, SID, testImage } from "../../support/ui.tsx";

const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });
const read = (text: string): RigEventBody => ({ type: "prompt_read", sessionId: SID, text });

type Mounted = Awaited<ReturnType<typeof mountApp>>;

/** "work" read and under way, with these messages not read yet. */
const busyWith = (unread: string[], opts: Parameters<typeof mountApp>[0] = {}) =>
  mountApp({
    width: 160,
    events: [prompt("work"), read("work"), ...unread.map(prompt)],
    ...opts,
  });

/** Clicks the nth `label` from the top. */
async function click(app: Mounted, label: string, nth = 0) {
  const lines = (await app.frame()).split("\n");
  const hits = lines.flatMap((line, y) => {
    const at = line.indexOf(` · ${label}`);
    return at === -1 ? [] : [{ x: at + 3, y }];
  });
  const hit = hits[nth];
  if (!hit) throw new Error(`no "${label}" ${nth} on screen`);
  await app.setup.mockMouse.click(hit.x, hit.y);
  await Bun.sleep(5);
}

const count = (frame: string, text: string) => frame.split(text).length - 1;

describe("buttons under unread messages", () => {
  test("each has edit and cancel; the last has send now; a read one has none", async () => {
    const { frame, log } = await busyWith(["skip the docs", "add a test"]);
    const f = await frame();
    expect(count(f, "· edit · cancel")).toBe(2);
    expect(count(f, "· send now")).toBe(1);
    log.append(read("add a test"));
    const after = await frame();
    expect(after).not.toContain("· edit");
    expect(after).not.toContain("send now");
  });

  test("they go when the turn is stopped", async () => {
    const { frame, log } = await busyWith(["add a test"]);
    log.append({ type: "turn_end", sessionId: SID, stopReason: "cancelled" });
    expect(await frame()).not.toContain("· edit");
  });

  test("cancel takes back that message and leaves the input alone", async () => {
    const app = await busyWith(["skip the docs", "add a test"], {
      takeBack: () => ({ text: "skip the docs", images: [] }),
    });
    await app.setup.mockInput.typeText("draft");
    const first = app.log.all().find((e) => e.type === "user_prompt" && e.text === "skip the docs");
    await click(app, "edit · cancel", 0);
    expect(app.calls.takeBacks).toEqual([`e${first?.seq}`]);
    await app.setup.mockInput.typeText(" on");
    expect(await app.frame()).toContain("draft on");
  });

  test("edit puts the text and images back, ahead of the draft", async () => {
    const image = testImage("a.png");
    if (!image.ok) throw new Error("no image");
    const app = await busyWith(["skip the docs"], {
      takeBack: () => ({ text: "skip the docs", images: [image.attachment] }),
    });
    await app.setup.mockInput.typeText("draft");
    await click(app, "edit");
    await app.frameWhere((f) => f.includes("a.png"));
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(app.calls.prompts).toEqual(["skip the docs\n\ndraft"]);
    expect(app.calls.promptImages[0]?.map((i) => i.name)).toEqual(["a.png"]);
  });

  test("too late says so, and the input keeps its text", async () => {
    const app = await busyWith(["skip the docs"]);
    await app.setup.mockInput.typeText("draft");
    await click(app, "edit");
    expect(app.calls.notices).toEqual(["Claude has already read that message."]);
    expect(await app.frame()).toContain("draft");
  });

  test("send now takes the unread messages, not a command", async () => {
    const app = await busyWith(["skip the docs", "/context"]);
    await click(app, "send now");
    const sent = app.log.all().find((e) => e.type === "user_prompt" && e.text === "skip the docs");
    expect(app.calls.sendNows).toEqual([[[`e${sent?.seq}`], ""]]);
  });
});

describe("keys", () => {
  const chord = async (app: Mounted, second: string) => {
    app.setup.mockInput.pressKey("x", { ctrl: true });
    await app.frame();
    app.setup.mockInput.pressKey(second, { ctrl: true });
    await Bun.sleep(5);
    return app.frame();
  };

  test("ctrl+x ctrl+s sends the unread messages and the draft now", async () => {
    const app = await busyWith(["add a test"]);
    await app.setup.mockInput.typeText("and hurry");
    await chord(app, "s");
    expect(app.calls.sendNows.map(([keys, text]) => [keys.length, text])).toEqual([
      [1, "and hurry"],
    ]);
    expect(app.calls.prompts).toEqual([]);
    expect(await app.frame()).not.toContain("and hurry");
  });

  test("what could not be sent goes back to the input", async () => {
    const app = await busyWith(["add a test"], { unsent: { text: "add a test", images: [] } });
    await chord(app, "s");
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(app.calls.prompts).toEqual(["add a test"]);
    expect(app.calls.notices).toEqual(["Couldn't send that now. It is back in the input."]);
  });

  test("a command waits for the turn, and the rest goes now", async () => {
    const app = await busyWith(["add a test"]);
    await app.setup.mockInput.typeText("/compact now");
    await chord(app, "s");
    expect(app.calls.prompts).toEqual(["/compact now"]);
    expect(app.calls.sendNows.map(([keys, text]) => [keys.length, text])).toEqual([[1, ""]]);
  });

  test("between turns it sends the draft as Enter does", async () => {
    const app = await mountApp();
    await app.setup.mockInput.typeText("hello");
    await chord(app, "s");
    expect(app.calls.prompts).toEqual(["hello"]);
    expect(app.calls.sendNows).toEqual([]);
  });

  test("with nothing to send it does nothing", async () => {
    const app = await busyWith([]);
    await chord(app, "s");
    expect(app.calls.sendNows).toEqual([]);
  });

  test("ctrl+enter sends now where the terminal reports it", async () => {
    const app = await busyWith(["add a test"], { kittyKeyboard: true });
    app.setup.mockInput.pressEnter({ ctrl: true });
    await app.frame();
    expect(app.calls.sendNows).toHaveLength(1);
  });

  test("the hint says what ctrl+x waits for; another key drops it and types nothing", async () => {
    const app = await busyWith([]);
    app.setup.mockInput.pressKey("x", { ctrl: true });
    await app.frameWhere((f) => f.includes("ctrl+s send now"));
    app.setup.mockInput.pressKey("q");
    const f = await app.frameWhere((x) => !x.includes("ctrl+s send now"));
    expect(f).toContain("Ask Claude");
    app.setup.mockInput.pressKey("x", { ctrl: true });
    await app.frame();
    app.setup.mockInput.pressEscape();
    await Bun.sleep(60);
    await app.frameWhere((x) => !x.includes("ctrl+s send now"));
    expect(app.calls.cancels).toBe(0);
  });

  test("a narrow footer keeps ctrl+s, the first of the hints", async () => {
    const app = await busyWith([], { width: 112 });
    app.setup.mockInput.pressKey("x", { ctrl: true });
    const f = await app.frame();
    expect(f).toContain("ctrl+s send now");
    expect(f).not.toContain("redacted mode");
  });

  test("up on an empty input edits the newest unread message", async () => {
    const app = await busyWith(["skip the docs", "add a test"], {
      takeBack: () => ({ text: "add a test", images: [] }),
    });
    const newest = app.log.all().findLast((e) => e.type === "user_prompt");
    app.setup.mockInput.pressArrow("up");
    await Bun.sleep(5);
    expect(app.calls.takeBacks).toEqual([`e${newest?.seq}`]);
    app.setup.mockInput.pressEnter();
    await app.frame();
    expect(app.calls.prompts).toEqual(["add a test"]);
  });

  test("up with text in the input stays in the input", async () => {
    const app = await busyWith(["add a test"]);
    await app.setup.mockInput.typeText("draft");
    app.setup.mockInput.pressArrow("up");
    await Bun.sleep(5);
    expect(app.calls.takeBacks).toEqual([]);
  });
});
