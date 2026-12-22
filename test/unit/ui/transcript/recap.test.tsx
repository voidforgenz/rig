import { describe, expect, test } from "bun:test";
import { mountApp, SID } from "../../../support/ui.tsx";

describe("recap block", () => {
  test("renders a RECAP band, the sentence and the open loops", async () => {
    const { frame } = await mountApp({
      events: [
        { type: "recap", sessionId: SID, recap: "Wiring the recap.", loops: ["Fix tests", "Docs"] },
      ],
    });
    const f = await frame();
    expect(f).toContain("RECAP");
    expect(f).toContain("Wiring the recap.");
    expect(f).toContain("Open loops");
    expect(f).toContain("· Fix tests");
    expect(f).toContain("· Docs");
  });

  test("loops only: no sentence, still headed", async () => {
    const { frame } = await mountApp({
      events: [{ type: "recap", sessionId: SID, loops: ["Only loop"] }],
    });
    const f = await frame();
    expect(f).toContain("RECAP");
    expect(f).toContain("· Only loop");
  });

  test("a keypress asks for the recap first with the tab's last input, then types", async () => {
    let at = 1_000;
    const { setup, calls, frame } = await mountApp({ now: () => at });
    await setup.mockInput.typeText("a");
    at = 1_000 + 20 * 60_000;
    await setup.mockInput.typeText("b");
    expect(calls.recaps).toEqual([
      ["t1", undefined, 1_000],
      ["t1", 1_000, at],
    ]);
    expect(await frame()).toContain("ab");
  });

  test("the block lands before the key is handled", async () => {
    const { setup, calls, frame, log } = await mountApp();
    // The harness action only records; make it append like the manager would.
    const record = calls.recaps.push.bind(calls.recaps);
    calls.recaps.push = (...items) => {
      log.append({ type: "recap", sessionId: SID, recap: "Back again.", loops: [] });
      return record(...items);
    };
    await setup.mockInput.typeText("x");
    const f = await frame();
    expect(f).toContain("Back again.");
    expect(f).toContain("x");
  });

  test("switching tabs asks for the new tab's recap", async () => {
    const { setup, calls, addTab } = await mountApp();
    addTab("t2", "sess-2");
    calls.recaps.length = 0;
    setup.mockInput.pressKey("1", { meta: true });
    await setup.renderOnce();
    expect(calls.recaps.map((r) => r[0])).toContain("t1");
    expect(calls.recaps.at(-1)?.[0]).toBe("t1");
  });

  test("the recap is requested before the key that follows the idle gap is handled", async () => {
    let at = 1_000;
    const { setup, calls } = await mountApp({ now: () => at });
    const order: string[] = [];
    const record = calls.recaps.push.bind(calls.recaps);
    calls.recaps.push = (...items) => {
      order.push("recap");
      return record(...items);
    };
    const prompt = calls.prompts.push.bind(calls.prompts);
    calls.prompts.push = (...items) => {
      order.push("prompt");
      return prompt(...items);
    };
    await setup.mockInput.typeText("x");
    order.length = 0;
    at += 20 * 60_000;
    setup.mockInput.pressEnter();
    await setup.renderOnce();
    expect(order).toEqual(["recap", "prompt"]);
  });
});
