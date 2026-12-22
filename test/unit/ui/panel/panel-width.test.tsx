import { describe, expect, test } from "bun:test";
import { panelLayout } from "../../../../src/ui/panel/nav.ts";
import { mountApp } from "../../../support/ui.tsx";

describe("panel width", () => {
  test("drawn width is min(saved, columns - 72)", () => {
    expect(panelLayout(58, 200)).toEqual({ width: 58, narrow: false, overlayWidth: 58 });
    expect(panelLayout(58, 120)).toEqual({ width: 48, narrow: false, overlayWidth: 58 });
  });

  test("narrow below 38 drawn columns; overlay keeps the saved width clamped to the terminal", () => {
    expect(panelLayout(58, 109).narrow).toBe(true);
    expect(panelLayout(58, 110).narrow).toBe(false);
    expect(panelLayout(72, 80).overlayWidth).toBe(72);
    expect(panelLayout(72, 70).overlayWidth).toBe(70);
  });

  test("the panel draws at the saved width on a wide terminal", async () => {
    const { frame } = await mountApp({
      width: 200,
      height: 30,
      layout: { panelWidth: 50, tickerWidth: 26, collapsed: [] },
    });
    const lines = (await frame()).split("\n");
    expect(lines.some((l) => [...l][150] === "│")).toBe(true);
  });

  test("the ticker takes its columns from the panel's room only when it shows", async () => {
    // 160 columns: 160 - 26 - 72 = 62 of room, so the saved 58 draws whole; the panel's left
    // border sits at column 160 - 58.
    const wide = await mountApp({
      width: 160,
      height: 30,
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
    });
    expect((await wide.frame()).split("\n").some((l) => [...l][102] === "│")).toBe(true);
    // 139 columns: no ticker, so 139 - 72 = 67 of room and the panel still draws at 58.
    const narrow = await mountApp({
      width: 139,
      height: 30,
      layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
    });
    expect((await narrow.frame()).split("\n").some((l) => [...l][81] === "│")).toBe(true);
  });

  test("the ticker's columns shrink the panel where the saved width no longer fits", async () => {
    // 150 columns: 150 - 27 - 72 = 51; 140: 41. Either way the thread keeps 72, so the panel's
    // left border sits at column 26 + 1 + 72 = 99.
    for (const width of [150, 140]) {
      const app = await mountApp({
        width,
        height: 30,
        layout: { panelWidth: 58, tickerWidth: 26, collapsed: [] },
      });
      const lines = (await app.frame()).split("\n");
      expect(lines.some((l) => [...l][99] === "│")).toBe(true);
    }
  });
});
