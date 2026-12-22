import { describe, expect, test } from "bun:test";
import { mountApp, SID } from "../../../support/ui.tsx";

async function mounted() {
  const app = await mountApp({
    events: [{ type: "user_prompt", sessionId: SID, text: "copy this phrase please" }],
  });
  const copied: string[] = [];
  app.setup.renderer.copyToClipboardOSC52 = (text: string) => {
    copied.push(text);
    return true;
  };
  const lines = (await app.frame()).split("\n");
  const y = lines.findIndex((l) => l.includes("copy this phrase"));
  const x = (lines[y] as string).indexOf("copy this phrase");
  return { ...app, copied, x, y };
}

describe("copy", () => {
  test("dragging over text copies it on release", async () => {
    const { setup, copied, x, y } = await mounted();
    await setup.mockMouse.drag(x, y, x + "copy this".length - 1, y);
    expect(copied).toEqual(["copy this"]);
  });

  test("a plain click leaves the clipboard alone", async () => {
    const { setup, copied, x, y } = await mounted();
    await setup.mockMouse.click(x, y);
    expect(copied).toEqual([]);
  });
});
