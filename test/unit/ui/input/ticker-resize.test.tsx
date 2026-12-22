import { describe, expect, test } from "bun:test";
import { HUD_ROWS, mountApp } from "../../../support/ui.tsx";

const layout = (tickerWidth: number) => ({ panelWidth: 58, tickerWidth, collapsed: [] });
const ROW = HUD_ROWS + 3;

/** Columns on the body row where a `│` edge is drawn. */
const edges = (frame: string) =>
  [...(frame.split("\n")[ROW] ?? "")].flatMap((c, i) => (c === "│" ? [i] : []));

describe("ticker resize", () => {
  test("the ticker's right edge is drawn right after its column", async () => {
    const { frame } = await mountApp({ width: 200, layout: layout(26) });
    expect(edges(await frame())[0]).toBe(26);
  });

  test("dragging the edge right widens the ticker, shrinks the thread and saves on release", async () => {
    const { setup, frame, savedLayouts } = await mountApp({ width: 200, layout: layout(26) });
    const before = edges(await frame());
    await setup.mockMouse.drag(26, ROW, 36, ROW);
    const after = edges(await frame());
    expect(after[0]).toBe(36);
    // The panel's edge stays put: the thread gave up the columns.
    expect(after.at(-1)).toBe(before.at(-1));
    expect(savedLayouts.at(-1)?.tickerWidth).toBe(36);
    expect(savedLayouts.at(-1)?.panelWidth).toBe(58);
  });

  test("the drag clamps to 22..48", async () => {
    const { setup, frame, savedLayouts } = await mountApp({ width: 200, layout: layout(26) });
    await setup.mockMouse.drag(26, ROW, 120, ROW);
    expect(savedLayouts.at(-1)?.tickerWidth).toBe(48);
    expect(edges(await frame())[0]).toBe(48);
    await setup.mockMouse.drag(48, ROW, 0, ROW);
    expect(savedLayouts.at(-1)?.tickerWidth).toBe(22);
    expect(edges(await frame())[0]).toBe(22);
  });

  test("a saved width draws the ticker at that width", async () => {
    const { frame } = await mountApp({ width: 200, layout: layout(40) });
    expect(edges(await frame())[0]).toBe(40);
  });

  test("the ticker still hides under 140 columns, edge and all", async () => {
    const { frame } = await mountApp({ width: 139, layout: layout(26) });
    expect(edges(await frame()).includes(26)).toBe(false);
  });

  test("a resize saves the panel width and the collapsed sections it started with", async () => {
    const { setup, savedLayouts } = await mountApp({ width: 200, layout: layout(26) });
    await setup.mockMouse.drag(26, ROW, 30, ROW);
    expect(savedLayouts.at(-1)).toEqual({ panelWidth: 58, tickerWidth: 30, collapsed: [] });
  });
});
