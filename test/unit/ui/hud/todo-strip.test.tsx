import { describe, expect, test } from "bun:test";
import { RGBA } from "@opentui/core";
import { testRender } from "@opentui/solid";
import type { BuildInfo } from "../../../../src/platform/build-info.ts";
import { VERSION } from "../../../../src/platform/version.ts";
import type { PlanEntry, Stage } from "../../../../src/state/stages.ts";
import { STRIP_MIN, TodoStrip } from "../../../../src/ui/hud/todo-strip.tsx";
import { GUTTER } from "../../../../src/ui/theme/spacing.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";

const theme = createTheme("dark", "truecolor");

async function rows(tasks: PlanEntry[], width = 60, carried: Stage[] = [], build?: BuildInfo) {
  const setup = await testRender(
    () => (
      <ThemeContext.Provider value={theme}>
        <TodoStrip tasks={tasks} width={width} carried={carried} build={build} />
      </ThemeContext.Provider>
    ),
    { width: width + 2 * GUTTER, height: 4 },
  );
  await setup.renderOnce();
  return setup.captureCharFrame().split("\n");
}

const step = (content: string, status: PlanEntry["status"]): PlanEntry => ({ content, status });

describe("TodoStrip", () => {
  test("keeps GUTTER blank cells on its right (the last bar's own gap adds one)", async () => {
    for (const width of [STRIP_MIN, 60]) {
      const r = await rows([step("design: a", "in_progress")], width);
      for (const line of r.slice(0, 3)) {
        expect(line.trimEnd().length).toBeLessThanOrEqual(width + 2 * GUTTER - GUTTER - 1);
      }
    }
  });

  test("after a clear, stages the earlier session finished stay ticked before any plan", async () => {
    const r = await rows([], 60, ["design", "testing"]);
    expect(r[0]?.trim().split(/\s{2,}/)).toEqual([
      "DESIGN ✓",
      "ARCH ·",
      "QUALITY ·",
      "TESTS ✓",
      "PERF ·",
    ]);
    expect(r[2]?.trim()).toBe("");
  });

  test("no plan: five waiting stages and ghost bars, nothing else", async () => {
    const r = await rows([]);
    expect(r[0]?.trim().split(/\s{2,}/)).toEqual([
      "DESIGN ○",
      "ARCH ○",
      "QUALITY ○",
      "TESTS ○",
      "PERF ○",
    ]);
    expect(r[1]?.trim().split(/\s+/)).toEqual(Array(5).fill("░".repeat(10)));
  });

  const BUILD = { commit: { hash: "a1b2c3d", date: "2026-12-02" }, claude: "2.1.354" };

  test("the version line spans the bars, a blank row under them", async () => {
    const r = await rows([], 60, [], BUILD);
    expect(r[2]?.trim()).toBe("");
    expect(r[3]?.trim().split(/\s{3,}/)).toEqual([
      `RIG v${VERSION}`,
      "a1b2c3d · 2 Dec",
      "CLAUDE CODE 2.1.354",
    ]);
    expect(r[3]?.indexOf("RIG")).toBe(r[1]?.indexOf("░"));
    expect(r[3]?.trimEnd().length).toBe(r[1]?.trimEnd().length);
  });

  test("a narrower strip drops version items from the right, never Rig's own", async () => {
    const mid = await rows([], 40, [], BUILD);
    expect(mid[3]?.trim()).toMatch(/^RIG v\S+ {3,}a1b2c3d · 2 Dec$/);
    expect((await rows([], STRIP_MIN, [], BUILD))[3]?.trim()).toBe(`RIG v${VERSION}`);
  });

  test("before anything is read the line is Rig's version alone", async () => {
    expect((await rows([]))[3]?.trim()).toBe(`RIG v${VERSION}`);
  });

  test("a wide strip caps each stage at 12 cells", async () => {
    const r = await rows([], 150);
    expect(r[1]?.trim().split(/\s+/)).toEqual(Array(5).fill("░".repeat(11)));
    expect(r[2]?.trim()).toBe("");
  });

  test("a tagged plan: marks per stage, no heading and no task text", async () => {
    const r = await rows(
      [
        step("design: sketch the strip", "completed"),
        step("arch: split the helper", "in_progress"),
        step("tests: cover the widths", "pending"),
      ],
      60,
    );
    expect(r[0]?.trim().split(/\s{2,}/)).toEqual([
      "DESIGN ✓",
      "ARCH ▸",
      "QUALITY ·",
      "TESTS ○",
      "PERF ·",
    ]);
    // Done, current and skipped stages are full; the pending one is empty.
    expect(r[1]?.trim().split(/\s+/)).toEqual(["█", "█", "█", "░", "█"].map((g) => g.repeat(10)));
    expect(r[2]?.trim()).toBe("");
    expect(r.join("\n")).not.toMatch(/TODO|round|\bof\b|split the helper/);
  });

  test("a stage with nothing to do draws its label and bar in blue (gauge glyphs)", async () => {
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <TodoStrip tasks={[step("design: one", "in_progress")]} width={60} />
        </ThemeContext.Provider>
      ),
      { width: 60 + 2 * GUTTER, height: 4 },
    );
    await setup.renderOnce();
    const lines = setup.captureSpans().lines;
    const blue = RGBA.fromHex(theme.info);
    const perf = lines[0]?.spans.find((sp) => sp.text.includes("PERF"));
    const design = lines[0]?.spans.find((sp) => sp.text.includes("DESIGN"));
    const bars = (lines[1]?.spans ?? []).filter((sp) => sp.text.includes("█"));
    expect(perf?.fg.equals(blue)).toBe(true);
    expect(design?.fg.equals(blue)).toBe(false);
    expect(bars.at(-1)?.fg.equals(blue)).toBe(true);
  });

  test("done and current stages are claude green, pending muted over a border bar", async () => {
    const setup = await testRender(
      () => (
        <ThemeContext.Provider value={theme}>
          <TodoStrip
            tasks={[
              step("design: a", "completed"),
              step("arch: b", "in_progress"),
              step("tests: c", "pending"),
            ]}
            width={60}
          />
        </ThemeContext.Provider>
      ),
      { width: 60 + 2 * GUTTER, height: 4 },
    );
    await setup.renderOnce();
    const lines = setup.captureSpans().lines;
    const find = (row: number, text: string) =>
      lines[row]?.spans.find((sp) => sp.text.includes(text));
    const claude = RGBA.fromHex(theme.claude);
    expect(find(0, "DESIGN")?.fg.equals(claude)).toBe(true);
    expect(find(0, "ARCH")?.fg.equals(claude)).toBe(true);
    expect(find(0, "TESTS")?.fg.equals(RGBA.fromHex(theme.muted))).toBe(true);
    const bars = (lines[1]?.spans ?? []).filter((sp) => /[█░]/.test(sp.text));
    expect(bars[0]?.text).toContain("█");
    expect(bars[0]?.fg.equals(claude)).toBe(true);
    const pending = bars.find((sp) => sp.text.includes("░"));
    expect(pending?.fg.equals(RGBA.fromHex(theme.border))).toBe(true);
  });

  test("a finished plan adds no heading, count or caption", async () => {
    const r = await rows([step("design: one", "completed"), step("two", "completed")]);
    expect(r[2]?.trim()).toBe("");
    expect(r.join("\n")).not.toMatch(/TODO|round|\bof\b|done|one|two/);
  });

  test("an untagged current task never shows under the bars", async () => {
    const r = await rows([step("one", "completed"), step("two", "pending")]);
    expect(r[2]?.trim()).toBe("");
    expect(r[0]).not.toContain("▸");
  });

  test("the narrowest strip keeps five separate short labels", async () => {
    const r = await rows([step("design: one", "in_progress")], STRIP_MIN);
    expect(r[0]?.trim().split(/\s+/)).toEqual(["DSGN", "ARCH", "QUAL", "TEST", "PERF"]);
    expect(r[1]?.trim().split(/\s+/)).toEqual(Array(5).fill("█".repeat(4)));
  });

  test("a mid-width strip keeps the marks on short labels", async () => {
    const r = await rows([step("design: one", "in_progress")], 40);
    expect(r[0]?.trim()).toBe("DSGN ▸ ARCH · QUAL · TEST · PERF ·");
  });
});
