import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { mountApp, permission, SID } from "../../../support/ui.tsx";

const offered = (sessionId = SID): RigEventBody => ({
  type: "fresh_start",
  sessionId,
  phase: "offered",
});
const DRAFT = "Continue Rig APP-97: the list is built.";
const drafted = (draft = DRAFT): RigEventBody => ({
  type: "fresh_start",
  sessionId: SID,
  phase: "drafted",
  draft,
});

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

describe("fresh-start window", () => {
  test("a green FRESH START band; writing until drafted, then the draft and the keys", async () => {
    const { setup, log, frame, theme } = await mountApp({ events: [offered()] });
    let f = await frame();
    expect(f).toContain("fresh start");
    expect(f).toContain("Task list done. Continue in a fresh context?");
    expect(f).toContain("Writing starter prompt…");
    const title = setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .find((s) => s.text.includes("fresh start"));
    expect(hex(title?.fg)).toBe(theme.ok);
    expect(hex(title?.bg)).toBe(theme.okBand);

    log.append(drafted());
    f = await frame();
    expect(f).toContain(DRAFT);
    expect(f).toContain("y yes · n no · e edit");
    expect(f).not.toContain("Writing starter prompt…");
  });

  test("y continues in a fresh session with the draft", async () => {
    const { setup, calls, frame } = await mountApp({ events: [offered(), drafted()] });
    await frame();
    await setup.mockInput.typeText("y");
    expect(calls.continues).toEqual([DRAFT]);
    expect(calls.freshCloses).toBe(1);
    expect(await frame()).not.toContain("fresh start");
  });

  test("y before the draft is ready waits, then continues once drafted", async () => {
    const { setup, calls, log, frame } = await mountApp({ events: [offered()] });
    await frame();
    await setup.mockInput.typeText("y");
    expect(calls.continues).toEqual([]);
    expect(await frame()).toContain("fresh start");
    log.append(drafted());
    await frame();
    expect(calls.continues).toEqual([DRAFT]);
    expect(await frame()).not.toContain("fresh start");
  });

  test("y pressed while drafting does not continue when the offer closes undrafted", async () => {
    const { setup, calls, log, frame } = await mountApp({ events: [offered()] });
    await frame();
    await setup.mockInput.typeText("y");
    log.append({ type: "fresh_start", sessionId: SID, phase: "closed" });
    log.append({
      type: "notice",
      message: "Couldn't write a starter prompt; /handoff to try again",
    });
    const f = await frame();
    expect(calls.continues).toEqual([]);
    expect(f).not.toContain("fresh start");
    expect(f).toContain("Couldn't write a starter prompt");
  });

  test("e opens the handoff window with the draft; enter sends it", async () => {
    const { setup, calls, frameWhere } = await mountApp({ events: [offered(), drafted()] });
    await frameWhere((f) => f.includes("fresh start"));
    await setup.mockInput.typeText("e");
    const f = await frameWhere((x) => x.includes("handoff"));
    expect(f).toContain(DRAFT);
    expect(f).not.toContain("fresh start");
    expect(calls.handoffs).toBe(0);
    setup.mockInput.pressEnter();
    expect(calls.continues).toEqual([DRAFT]);
  });

  test("n closes it", async () => {
    const { setup, calls, frame } = await mountApp({ events: [offered(), drafted()] });
    await frame();
    await setup.mockInput.typeText("n");
    expect(calls.freshCloses).toBe(1);
    expect(calls.continues).toEqual([]);
    expect(await frame()).not.toContain("fresh start");
  });

  test("esc closes it", async () => {
    const { calls, frame, pressEsc } = await mountApp({ events: [offered()] });
    await frame();
    pressEsc();
    expect(calls.freshCloses).toBe(1);
    expect(await frame()).not.toContain("fresh start");
  });

  test("with a permission open, it opens only once the permission is answered", async () => {
    const { log, frame } = await mountApp({ events: [permission(), offered()] });
    let f = await frame();
    expect(f).toContain("permission");
    expect(f).not.toContain("fresh start");
    log.append({
      type: "permission_outcome",
      sessionId: SID,
      toolCallId: "tc1",
      optionId: "allow-once",
    });
    f = await frame();
    expect(f).not.toContain("permission ·");
    expect(f).toContain("fresh start");
  });

  test("a permission arriving while it shows takes over, and it comes back after", async () => {
    const { log, frame } = await mountApp({ events: [offered()] });
    expect(await frame()).toContain("fresh start");
    log.append(permission());
    let f = await frame();
    expect(f).toContain("permission");
    expect(f).not.toContain("fresh start");
    log.append({ type: "permission_outcome", sessionId: SID, toolCallId: "tc1" });
    f = await frame();
    expect(f).toContain("fresh start");
  });

  test("another open window keeps it back until closed", async () => {
    const { setup, log, frame, frameWhere, pressEsc } = await mountApp();
    setup.mockInput.pressKey("n", { ctrl: true });
    await frameWhere((f) => f.includes("new tab"));
    log.append(offered());
    expect(await frame()).not.toContain("fresh start");
    pressEsc();
    const f = await frame();
    expect(f).not.toContain("new tab");
    expect(f).toContain("fresh start");
  });

  test("a background tab's offer shows when the user switches to that tab", async () => {
    const { addTab, tabs, frame } = await mountApp();
    const second = addTab("t2", "s2");
    tabs.select("t1");
    second.log.append(offered("s2"));
    expect(await frame()).not.toContain("fresh start");
    tabs.select("t2");
    expect(await frame()).toContain("fresh start");
    tabs.select("t1");
    expect(await frame()).not.toContain("fresh start");
  });
});
