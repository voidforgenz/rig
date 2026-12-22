import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { mountApp, SID } from "../../../support/ui.tsx";

const filler: RigEventBody[] = Array.from({ length: 60 }, (_, i) => ({
  type: "user_prompt",
  sessionId: SID,
  text: `filler ${i}`,
}));
const layout = { panelWidth: 58, tickerWidth: 26, collapsed: ["earlier"] };

function at(frame: string, text: string): { x: number; y: number } {
  const lines = frame.split("\n");
  const y = lines.findIndex((l) => l.includes(text));
  if (y < 0) throw new Error(`"${text}" not on screen`);
  return { x: (lines[y] as string).indexOf(text) + 1, y };
}

describe("the jump to the latest row", () => {
  test("hidden while the chat sits at its end", async () => {
    const { frame } = await mountApp({ height: 40, events: filler, layout });
    expect(await frame()).not.toContain("↓ latest");
  });

  test("shows once the chat is scrolled up, and a click returns to the end", async () => {
    const { setup, frame } = await mountApp({ height: 40, events: filler, layout });
    const f = await frame();
    const { x, y } = at(f, "filler 59");
    for (let i = 0; i < 20; i++) await setup.mockMouse.scroll(x, y, "up");
    const up = await frame();
    expect(up).not.toContain("filler 59");
    expect(up).toContain("↓ latest");
    const pill = at(up, "↓ latest");
    await setup.mockMouse.click(pill.x, pill.y);
    await frame();
    const back = await frame();
    expect(back).toContain("filler 59");
    expect(back).not.toContain("↓ latest");
  });

  test("it sits inside the chat column, not over the sidebar", async () => {
    const { setup, frame } = await mountApp({ height: 40, width: 160, events: filler, layout });
    const f = await frame();
    const { x, y } = at(f, "filler 59");
    for (let i = 0; i < 20; i++) await setup.mockMouse.scroll(x, y, "up");
    const up = await frame();
    const row = up.split("\n").find((l) => l.includes("↓ latest")) ?? "";
    expect(row).toContain("↓ latest");
    expect(row.indexOf("↓ latest")).toBeLessThan(160 - 58);
    expect(row.indexOf("↓ latest")).toBeGreaterThan(26);
  });
});
