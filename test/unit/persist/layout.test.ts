import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clampTickerWidth,
  DEFAULT_LAYOUT,
  layoutPath,
  readLayout,
  writeLayout,
} from "../../../src/persist/layout.ts";

const tempDir = () => mkdtempSync(join(tmpdir(), "rig-layout-"));

test("a missing file gives the defaults", () =>
  expect(readLayout(join(tempDir(), "layout.json"))).toEqual({
    panelWidth: 58,
    tickerWidth: 26,
    collapsed: ["earlier", "assumptions", "notes"],
  }));

test("invalid JSON or a wrong shape gives the defaults", () => {
  const path = join(tempDir(), "layout.json");
  writeFileSync(path, "{");
  expect(readLayout(path)).toEqual(DEFAULT_LAYOUT);
  writeFileSync(path, '{"panelWidth":"wide"}');
  expect(readLayout(path)).toEqual(DEFAULT_LAYOUT);
});

test("an out-of-range width is clamped", () => {
  const path = join(tempDir(), "layout.json");
  writeFileSync(path, '{"panelWidth":10,"collapsed":[]}');
  expect(readLayout(path).panelWidth).toBe(38);
  writeFileSync(path, '{"panelWidth":200,"collapsed":[]}');
  expect(readLayout(path).panelWidth).toBe(72);
});

test("write then read round-trips and leaves no temp file", () => {
  const dir = tempDir();
  const path = join(dir, "layout.json");
  writeLayout(path, { panelWidth: 50, tickerWidth: 40, collapsed: ["notes"] });
  expect(readLayout(path)).toEqual({ panelWidth: 50, tickerWidth: 40, collapsed: ["notes"] });
  expect(readdirSync(dir)).toEqual(["layout.json"]);
});

test("layoutPath is layout.json under Rig's home", () =>
  expect(layoutPath("/h/.rig")).toBe("/h/.rig/layout.json"));

test("collapsed ids that are no longer sections are dropped", () => {
  const path = join(tempDir(), "layout.json");
  writeFileSync(path, '{"panelWidth":58,"collapsed":["context","notes"]}');
  expect(readLayout(path)).toEqual({ panelWidth: 58, tickerWidth: 26, collapsed: ["notes"] });
});

test("a saved layout that collapsed the retired todo section still loads, without it", () => {
  const path = join(mkdtempSync(join(tmpdir(), "rig-layout-")), "layout.json");
  writeFileSync(path, '{"panelWidth":58,"collapsed":["todo","observer","notes"]}');
  expect(readLayout(path)).toEqual({
    panelWidth: 58,
    tickerWidth: 26,
    collapsed: ["observer", "notes"],
  });
});

test("a file without tickerWidth loads the default ticker width", () => {
  const path = join(tempDir(), "layout.json");
  writeFileSync(path, '{"panelWidth":50,"collapsed":[]}');
  expect(readLayout(path)).toEqual({ panelWidth: 50, tickerWidth: 26, collapsed: [] });
});

test("an invalid tickerWidth falls back to the default without failing the file", () => {
  const path = join(tempDir(), "layout.json");
  writeFileSync(path, '{"panelWidth":50,"tickerWidth":"wide","collapsed":["notes"]}');
  expect(readLayout(path)).toEqual({ panelWidth: 50, tickerWidth: 26, collapsed: ["notes"] });
});

test("open lists round-trip; a file without them reads as none open", () => {
  const path = join(tempDir(), "layout.json");
  writeLayout(path, { panelWidth: 58, tickerWidth: 26, collapsed: [], expanded: ["assumptions"] });
  expect(readLayout(path).expanded).toEqual(["assumptions"]);
  writeFileSync(path, '{"panelWidth":58,"collapsed":[]}');
  expect(readLayout(path).expanded).toBeUndefined();
});

test("an invalid or unknown open list is dropped without failing the file", () => {
  const path = join(tempDir(), "layout.json");
  writeFileSync(path, '{"panelWidth":50,"collapsed":["notes"],"expanded":"all"}');
  expect(readLayout(path)).toEqual({ panelWidth: 50, tickerWidth: 26, collapsed: ["notes"] });
  writeFileSync(path, '{"panelWidth":50,"collapsed":[],"expanded":["risk","assumptions"]}');
  expect(readLayout(path).expanded).toEqual(["assumptions"]);
});

test("the ticker width is clamped to 22..48", () => {
  expect(clampTickerWidth(5)).toBe(22);
  expect(clampTickerWidth(100)).toBe(48);
  expect(clampTickerWidth(30.4)).toBe(30);
  const path = join(tempDir(), "layout.json");
  writeFileSync(path, '{"panelWidth":58,"tickerWidth":10,"collapsed":[]}');
  expect(readLayout(path).tickerWidth).toBe(22);
  writeFileSync(path, '{"panelWidth":58,"tickerWidth":90,"collapsed":[]}');
  expect(readLayout(path).tickerWidth).toBe(48);
});
