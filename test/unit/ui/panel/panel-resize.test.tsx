import { describe, expect, test } from "bun:test";
import type { RigEventBody } from "../../../../src/state/events.ts";
import { HUD_ROWS, mountApp, SID } from "../../../support/ui.tsx";

const prompt = (text: string): RigEventBody => ({ type: "user_prompt", sessionId: SID, text });
const flagged: RigEventBody = {
  type: "tool_call",
  sessionId: SID,
  toolCallId: "t1",
  toolName: "Bash",
  kind: "execute",
  title: "Delete build output",
  status: "completed",
  rawInput: { command: "rm -rf dist" },
};

function hex(rgba: { buffer: ArrayLike<number> } | undefined): string | undefined {
  const b = rgba?.buffer;
  if (!b) return undefined;
  return `#${[b[0], b[1], b[2]].map((v) => (v ?? 0).toString(16).padStart(2, "0")).join("")}`;
}

type Mounted = Awaited<ReturnType<typeof mountApp>>;

/** Background of the first span holding `text`, after a render. */
async function bgOf(setup: Mounted["setup"], text: string) {
  await setup.renderOnce();
  const span = setup
    .captureSpans()
    .lines.slice(HUD_ROWS)
    .flatMap((l) => l.spans)
    .find((s) => s.text.includes(text));
  return hex(span?.bg);
}

/** A wide terminal: the panel draws at its saved 58, so its edge is column 142. */
async function wide() {
  const app = await mountApp({
    width: 200,
    layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
  });
  const copied: string[] = [];
  app.setup.renderer.copyToClipboardOSC52 = (text: string) => {
    copied.push(text);
    return true;
  };
  const lines = (await app.frame()).split("\n");
  const y = lines.findIndex((l, i) => i >= HUD_ROWS && l.includes("changes"));
  return { ...app, copied, y };
}

/** Foreground of the cell at column `x` on row `y`, after a render. */
async function fgAt(setup: Mounted["setup"], x: number, y: number) {
  await setup.renderOnce();
  let col = 0;
  for (const span of setup.captureSpans().lines[y]?.spans ?? []) {
    const w = [...span.text].length;
    if (x < col + w) return hex(span.fg);
    col += w;
  }
  return undefined;
}

const edgeAt = (frame: string, y: number) => [...(frame.split("\n")[y] ?? "")].indexOf("│", 100);

describe("panel resize", () => {
  test("dragging the panel's left edge left widens it and saves on release", async () => {
    const { setup, frame, savedLayouts, y } = await wide();
    expect(edgeAt(await frame(), y)).toBe(142);
    await setup.mockMouse.drag(142, y, 132, y);
    expect(edgeAt(await frame(), y)).toBe(132);
    expect(savedLayouts.at(-1)?.panelWidth).toBe(68);
  });

  test("the drag clamps to 38..72", async () => {
    const { setup, frame, savedLayouts, y } = await wide();
    await setup.mockMouse.drag(142, y, 199, y);
    expect(savedLayouts.at(-1)?.panelWidth).toBe(38);
    expect(edgeAt(await frame(), y)).toBe(162);
    await setup.mockMouse.drag(162, y, 0, y);
    expect(savedLayouts.at(-1)?.panelWidth).toBe(72);
    expect(edgeAt(await frame(), y)).toBe(128);
  });

  test("the edge is accent while hovered and dragging, border otherwise", async () => {
    const { setup, theme, y } = await wide();
    expect(await fgAt(setup, 142, y)).toBe(theme.border);
    await setup.mockMouse.moveTo(142, y);
    expect(await fgAt(setup, 142, y)).toBe(theme.accent);
    await setup.mockMouse.pressDown(142, y);
    await setup.mockMouse.moveTo(136, y);
    expect(await fgAt(setup, 136, y)).toBe(theme.accent);
    await setup.mockMouse.release(136, y);
    await setup.mockMouse.moveTo(10, y);
    expect(await fgAt(setup, 136, y)).toBe(theme.border);
  });

  test("a click on the edge without moving leaves it unlit once the pointer leaves", async () => {
    const { setup, theme, savedLayouts, y } = await wide();
    await setup.mockMouse.click(142, y);
    await setup.mockMouse.moveTo(10, y);
    expect(await fgAt(setup, 142, y)).toBe(theme.border);
    expect(savedLayouts).toEqual([]);
  });

  test("dragging the edge copies nothing", async () => {
    const { setup, copied, y } = await wide();
    await setup.mockMouse.drag(142, y, 120, y);
    expect(copied).toEqual([]);
  });

  test("with the panel focused, ] widens and [ narrows by 4, saving each time", async () => {
    const { setup, frame, savedLayouts, y } = await wide();
    setup.mockInput.pressKey("p", { ctrl: true });
    setup.mockInput.pressKey("]");
    expect(savedLayouts.at(-1)?.panelWidth).toBe(62);
    expect(edgeAt(await frame(), y)).toBe(138);
    setup.mockInput.pressKey("[");
    expect(savedLayouts.map((l) => l.panelWidth)).toEqual([62, 58]);
    expect(edgeAt(await frame(), y)).toBe(142);
  });

  test("a resize saves the collapsed sections it started with", async () => {
    const { setup, savedLayouts } = await wide();
    setup.mockInput.pressKey("p", { ctrl: true });
    setup.mockInput.pressKey("]");
    expect(savedLayouts.at(-1)).toEqual({ panelWidth: 62, tickerWidth: 26, collapsed: [] });
  });
});

describe("panel focus cursor", () => {
  test("ctrl+p focuses the panel with nothing to jump to", async () => {
    const { setup, calls, theme, pressEsc } = await mountApp({ height: 50 });
    expect(await bgOf(setup, "health")).not.toBe(theme.sel);
    setup.mockInput.pressKey("p", { ctrl: true });
    // The first shown section's title band.
    expect(await bgOf(setup, "health")).toBe(theme.sel);
    expect(await bgOf(setup, "changes")).not.toBe(theme.sel);
    await setup.mockInput.typeText("zz");
    pressEsc();
    expect(await bgOf(setup, "health")).not.toBe(theme.sel);
    await setup.mockInput.typeText("hi");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["hi"]);
  });

  test("↑↓ walk titles and rows; enter on a row jumps and leaves the panel", async () => {
    const filler = Array.from({ length: 60 }, (_, i) => prompt(`filler ${i}`));
    const { setup, frame, calls, theme } = await mountApp({
      height: 50,
      events: [prompt("start"), flagged, ...filler],
    });
    expect(await frame()).not.toContain("Delete build output");
    setup.mockInput.pressKey("p", { ctrl: true });
    // Up from the first entry wraps to the last title.
    setup.mockInput.pressArrow("up");
    expect(await bgOf(setup, "notes")).toBe(theme.sel);
    setup.mockInput.pressArrow("down");
    expect(await bgOf(setup, "health")).toBe(theme.sel);
    setup.mockInput.pressArrow("down");
    expect(await bgOf(setup, "changes")).toBe(theme.sel);
    for (let i = 0; i < 10 && (await bgOf(setup, "risk")) !== theme.sel; i++) {
      setup.mockInput.pressArrow("down");
    }
    expect(await bgOf(setup, "risk")).toBe(theme.sel);
    expect(await frame()).not.toContain("› ✕ Deletes files");
    setup.mockInput.pressArrow("down");
    expect(await frame()).toContain("› ✕ Deletes files");
    setup.mockInput.pressEnter();
    await frame();
    expect(await frame()).toContain("Delete build output");
    await setup.mockInput.typeText("hi");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual(["hi"]);
  });

  test("enter on a title toggles it and stays in the panel", async () => {
    const { setup, calls, theme } = await mountApp({ height: 50 });
    setup.mockInput.pressKey("p", { ctrl: true });
    setup.mockInput.pressEnter();
    expect(await bgOf(setup, "health")).toBe(theme.sel);
    await setup.mockInput.typeText("hi");
    setup.mockInput.pressEnter();
    expect(calls.prompts).toEqual([]);
  });
});
