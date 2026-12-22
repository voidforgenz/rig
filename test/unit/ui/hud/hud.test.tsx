import { describe, expect, test } from "bun:test";
import { RGBA, TextAttributes } from "@opentui/core";
import { testRender } from "@opentui/solid";
import { VERSION } from "../../../../src/platform/version.ts";
import { initialObserver } from "../../../../src/state/observer.ts";
import type { PlanEntry } from "../../../../src/state/stages.ts";
import type { Limits } from "../../../../src/state/usage.ts";
import { bigDigits } from "../../../../src/text/format.ts";
import { contextTone, Hud, spentLabel } from "../../../../src/ui/hud/hud.tsx";
import { observerBand } from "../../../../src/ui/panel/sections/observer.tsx";
import { GUTTER } from "../../../../src/ui/theme/spacing.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";

const theme = createTheme("dark", "truecolor");
const NOW = 10_000_000;
/** The turn column is the turn's big digits and a three-cell gap, so CONTEXT starts that far past the gutter. */
const TURN_COL = (bigDigits("02")[0]?.length ?? 0) + 3;
const CONTEXT_AT = GUTTER + TURN_COL;
const HOUR = 3_600_000;

const limits: Limits = {
  fiveHour: { percent: 38, resets: "3pm" },
  week: { percent: 12, resets: "Mon" },
  models: [{ name: "Fable", percent: 61, resets: "Mon" }],
  available: true,
};
const plan: PlanEntry[] = [
  { content: "Write the failing test", status: "completed" },
  { content: "Implement the strip", status: "in_progress" },
  { content: "Run the gates", status: "pending" },
];
async function mount(props: Partial<Parameters<typeof Hud>[0]> = {}, height = 7, width = 180) {
  const hudProps: Parameters<typeof Hud>[0] = {
    turn: 2,
    percent: 38,
    cost: { amount: 0.4249, currency: "USD" },
    since: NOW - 12 * 60_000,
    now: NOW,
    limits,
    tasks: plan,
    compact: false,
  };
  Object.assign(hudProps, props);
  const setup = await testRender(
    () => (
      <ThemeContext.Provider value={theme}>
        <Hud {...hudProps} />
      </ThemeContext.Provider>
    ),
    { width, height },
  );
  await setup.renderOnce();
  return setup;
}
async function frame(props: Partial<Parameters<typeof Hud>[0]> = {}, height = 7, width = 180) {
  return (await mount(props, height, width)).captureCharFrame().split("\n");
}
/** The span drawn at cell `x` of `row`. */
function spanAt(setup: Awaited<ReturnType<typeof mount>>, row: number, x: number) {
  let at = 0;
  for (const span of setup.captureSpans().lines[row]?.spans ?? []) {
    if (x < at + span.width) return span;
    at += span.width;
  }
  return undefined;
}
const ints = (hex: string) => RGBA.fromHex(hex).toInts();

describe("the context reading above the bar", () => {
  const noLimits: Limits = { week: { percent: 12 }, models: [], available: true };
  test("no data before the first reading", async () => {
    const lines = await frame({ percent: undefined, cost: undefined, limits: noLimits });
    expect(lines[2]).toContain("no data");
    expect(lines[2]).not.toContain("—");
  });
  test("the token count once known", async () => {
    const lines = await frame({ used: 610_000, size: 1_000_000, limits: noLimits });
    expect(lines[2]).toContain("610K/1M");
    expect(lines[2]).not.toContain("no data");
  });
  test("TOKENS heads the tail; a short cue sits beside it, a long one replaces it", async () => {
    const plain = await frame({ used: 76_000, size: 200_000 });
    expect(plain[1]).toContain("TOKENS");
    const local = await frame({ percent: 80, local: true });
    expect(local[1]).toContain("TOKENS near limit");
    const claude = await frame({ percent: 80 });
    expect(claude[1]).toContain("compact soon");
    expect(claude[1]).not.toContain("TOKENS");
  });
});

describe("spentLabel", () => {
  test("formats spend", () => {
    expect(spentLabel(undefined)).toBe("—");
    expect(spentLabel({ amount: 0.4249, currency: "USD" })).toBe("$0.42");
    expect(spentLabel({ amount: 0.5, currency: "EUR" })).toBe("0.50 EUR");
    expect(spentLabel({ amount: Number.NaN, currency: "USD" })).toBe("—");
  });
});

describe("contextTone", () => {
  test("danger from the warn percent", () => {
    expect(contextTone(75)).toBe("danger");
    expect(contextTone(74)).toBe("tool");
  });
});

describe("Hud near-limit cue and counts", () => {
  const warn = { percent: 80, used: 160_000, size: 200_000 };
  test("80% on a Claude tab says compact soon, with the counts", async () => {
    const text = (await frame(warn)).join("\n");
    expect(text).toContain("compact soon");
    expect(text).not.toContain("near limit");
    expect(text).toContain("160K/200K");
  });
  test("80% on a local tab says near limit", async () => {
    const text = (await frame({ ...warn, local: true })).join("\n");
    expect(text).toContain("near limit");
    expect(text).not.toContain("compact soon");
  });
  test("50% shows neither cue, and counts need both numbers", async () => {
    const text = (await frame({ percent: 50, used: 76_000, size: 200_000 })).join("\n");
    expect(text).not.toContain("compact soon");
    expect(text).not.toContain("near limit");
    expect(text).toContain("76K/200K");
    expect((await frame({ percent: 50, used: 76_000 })).join("\n")).not.toContain("/200K");
  });
  test("compact line carries the cue after the context reading", async () => {
    const [line] = await frame({ ...warn, compact: true }, 1);
    expect(line).toContain("CTX 80% · compact soon");
    const [local] = await frame({ ...warn, compact: true, local: true }, 1);
    expect(local).toContain("CTX 80% · near limit");
  });
});

describe("Hud", () => {
  test("full: six rows, blank, labels, big digits, spend; no stripe, model or mode", async () => {
    const rows = await frame();
    const text = rows.join("\n");
    for (const s of ["TURN", "CONTEXT", "$0.42", "in 12m"]) expect(text).toContain(s);
    for (const r of bigDigits("38")) expect(text).toContain(r);
    expect(text).not.toContain("SPENT");
    expect(text).not.toContain("╱");
    expect(text).not.toContain("◆");
    expect(text).not.toContain("Plan");
    expect(rows[0]?.trim()).toBe("");
    expect(rows[4]?.trim()).not.toBe("");
    expect(rows[5]?.trim()).toBe("");
    expect(rows[6]?.trim()).toBe("");
  });

  test("columns sit three spaces apart: TURN at GUTTER, CONTEXT after it, limits after the context tail", async () => {
    const rows = await frame();
    const labels = rows[1] ?? "";
    expect(labels.indexOf("TURN")).toBe(GUTTER);
    expect(labels.indexOf("CONTEXT")).toBe(CONTEXT_AT);
    const digitsCol = Math.max(13, (bigDigits("38")[0]?.length ?? 0) + 3);
    expect(labels.indexOf("5H")).toBe(CONTEXT_AT + digitsCol + 17);
    expect(labels.indexOf("WEEK") - labels.indexOf("5H")).toBe(17);
    // Widest context content is the 15-cell `$0.42 in 12m`-style tail; three spaces clear it.
    expect(rows[4]?.slice(CONTEXT_AT + digitsCol, CONTEXT_AT + digitsCol + 17)).toMatch(
      /\$0\.42 in 12m {3,}/,
    );
  });

  test("the context percent is a small % on the bottom digit row, one space after the digits", async () => {
    const rows = await frame();
    const digits = bigDigits("38");
    expect(rows[4]).toContain(`${digits[2]} %`);
  });

  test("the context bar and the limit bars share a row; counts sit above, spend below", async () => {
    const rows = await frame({ used: 76_000, size: 200_000 });
    // Context 38% and the 5H limit at 38% draw the same bar, twice on one row.
    expect(rows[3]?.match(/█████░░░░░░░░░/g)).toHaveLength(2);
    expect(rows[2]).toContain("76K/200K");
    expect(rows[4]).toContain("$0.42");
  });

  /** The TOKENS bar shows what fills the context, the type grid its legend. */
  const breakdown = {
    at: NOW,
    used: 40_000,
    size: 1_000_000,
    groups: {
      messages: 25_000,
      system: 6_000,
      tools: 4_000,
      memory: 4_000,
      skills: 1_200,
      buffer: 33_000,
    },
  };
  /** The TOKENS bar's 14 cells: their characters and colours, found under the counts. */
  async function tokensBar(props: Partial<Parameters<typeof Hud>[0]>) {
    const setup = await mount({ used: 76_000, size: 200_000, ...props });
    const rows = setup.captureCharFrame().split("\n");
    const x = rows[2]?.indexOf("76K/200K") ?? -1;
    const cells = Array.from({ length: 14 }, (_, i) => x + i);
    return {
      text: rows[3]?.slice(x, x + 14),
      colours: cells.map((c) => spanAt(setup, 3, c)?.fg.toInts()),
    };
  }

  test("with a /context reading the bar fills to the percent, its cells split by group", async () => {
    // 38% fills 5 cells; six groups in five keeps the five biggest (skills drops), one each.
    const bar = await tokensBar({ breakdown });
    expect(bar.text).toBe("█████░░░░░░░░░");
    const want = [theme.you, theme.info, theme.tool, theme.claude, theme.subtle];
    expect(bar.colours.slice(0, 5)).toEqual(want.map(ints));
    expect(bar.colours[5]).toEqual(ints(theme.border));
  });

  test("a fuller context gives the split more cells", async () => {
    // 72% fills 10 cells over 73.2k: msgs 3.4, buffer 4.5, the rest at their one-cell floor.
    const bar = await tokensBar({ breakdown, percent: 72 });
    expect(bar.text).toBe(`${"█".repeat(10)}${"░".repeat(4)}`);
    const want = [
      ...Array(3).fill(theme.you),
      theme.info,
      theme.tool,
      theme.claude,
      theme.orange,
      ...Array(3).fill(theme.subtle),
    ];
    expect(bar.colours.slice(0, 10)).toEqual(want.map(ints));
  });

  test("without a reading the TOKENS bar is one colour: tool, danger from 75%", async () => {
    const plain = await tokensBar({});
    expect(plain.text).toBe("█████░░░░░░░░░");
    expect(new Set(plain.colours.slice(0, 5).map(String))).toEqual(
      new Set([String(ints(theme.tool))]),
    );
    const hot = await tokensBar({ percent: 80 });
    expect(hot.colours[0]).toEqual(ints(theme.danger));
    expect(hot.colours[10]).toEqual(ints(theme.danger));
  });

  test("a local tab ignores a reading and draws one colour", async () => {
    const bar = await tokensBar({ breakdown, local: true });
    expect(bar.text).toBe("█████░░░░░░░░░");
    expect(bar.colours[4]).toEqual(ints(theme.tool));
  });

  test("limit columns: label, percent, 14-cell bar, nothing under the bar", async () => {
    const rows = await frame();
    expect(rows[1]).toMatch(/5H\s+WEEK\s+FABLE/);
    expect(rows[2]).toMatch(/38%\s+12%\s+61%/);
    expect(rows[3]).toContain("█████░░░░░░░░░");
    expect(rows[3]).toContain(" ██░░░░░░░░░░░░");
    expect(rows[3]).toContain("█████████░░░░░");
    const at = rows[1]?.indexOf("5H") ?? -1;
    expect(rows[4]?.slice(at, at + 3 * 17).trim()).toBe("");
    expect(rows.join("\n")).not.toContain("resets");
    expect(rows.join("\n")).not.toContain("all reset");
  });

  test("a percent past 100 is held to a full bar", async () => {
    const rows = await frame({
      limits: { week: { percent: 140 }, models: [], available: true },
    });
    expect(rows[2]).toContain("100%");
    expect(rows[3]).toContain("██████████████");
  });

  test("unknown limits show no data under 5H and WEEK and no model columns", async () => {
    const rows = await frame({ limits: undefined });
    expect(rows[1]).toMatch(/5H\s+WEEK/);
    expect(rows[1]).not.toContain("FABLE");
    expect(rows[2]).toMatch(/no data\s+no data/);
  });

  test("an account without limits shows no columns and no RESETS", async () => {
    const text = (await frame({ limits: { models: [], available: false } })).join("\n");
    for (const s of ["5H", "WEEK", "FABLE", "RESETS"]) expect(text).not.toContain(s);
  });

  test("5H with no /usage line: muted header, empty bar, n/a on Max, RESETS 5h n/a", async () => {
    const setup = await mount({ limits: { week: { percent: 5 }, models: [], available: true } });
    const rows = setup.captureCharFrame().split("\n");
    expect(rows[1]).toMatch(/5H\s+WEEK\s+RESETS/);
    const at = rows[1]?.indexOf("5H") ?? -1;
    expect(rows[2]?.slice(at)).toMatch(/^n\/a on Max\s+5%/);
    expect(rows[3]?.slice(at, at + 14)).toBe("░".repeat(14));
    expect(rows[2]).toMatch(/5h\s+n\/a/);
    expect(spanAt(setup, 1, at)?.fg.toInts()).toEqual(ints(theme.muted));
    const bold = (x: number) => (spanAt(setup, 1, x)?.attributes ?? 0) & TextAttributes.BOLD;
    expect(bold(at)).toBeFalsy();
    expect(bold(rows[1]?.indexOf("WEEK") ?? -1)).toBeTruthy();
    expect(spanAt(setup, 2, at)?.fg.toInts()).toEqual(ints(theme.muted));
    expect(spanAt(setup, 3, at)?.fg.toInts()).toEqual(ints(theme.border));
  });

  test("narrow drops RESETS, then models right-most first, then 5H, keeping WEEK last", async () => {
    const at = async (width: number) => (await frame({}, 7, width))[1] ?? "";
    expect(await at(156)).toMatch(/5H\s+WEEK\s+FABLE\s+RESETS/);
    const noResets = await at(155);
    expect(noResets).toMatch(/5H\s+WEEK\s+FABLE/);
    expect(noResets).not.toContain("RESETS");
    expect(await at(133)).toMatch(/5H\s+WEEK\s+FABLE/);
    const two = await at(132);
    expect(two).toMatch(/5H\s+WEEK/);
    expect(two).not.toContain("FABLE");
    expect(await at(116)).toMatch(/5H\s+WEEK/);
    const week = await at(115);
    expect(week).toContain("WEEK");
    expect(week).not.toContain("5H");
    expect(await at(99)).toContain("WEEK");
    expect(await at(98)).not.toContain("WEEK");
  });

  test("an n/a 5H drops before RESETS", async () => {
    const max: Limits = {
      week: { percent: 12 },
      models: [{ name: "Fable", percent: 61 }],
      available: true,
    };
    const at = async (width: number) => (await frame({ limits: max }, 7, width))[1] ?? "";
    expect(await at(156)).toMatch(/5H\s+WEEK\s+FABLE\s+RESETS/);
    const noFive = await at(155);
    expect(noFive).not.toContain("5H");
    expect(noFive).toMatch(/WEEK\s+FABLE\s+RESETS/);
    expect(await at(139)).toMatch(/WEEK\s+FABLE\s+RESETS/);
    const noResets = await at(138);
    expect(noResets).toMatch(/WEEK\s+FABLE/);
    expect(noResets).not.toContain("RESETS");
  });

  test("the right area shows the todo plan, not the observer", async () => {
    const rows = await frame();
    const text = rows.join("\n");
    expect(rows[1]).toContain("DESIGN ·");
    expect(text).not.toMatch(/TODO|round 1|1 of 3|Implement the strip/);
    expect(text).not.toContain("observer");
  });

  test("the todo strip sits against the right edge, its rows lined up", async () => {
    const width = 200;
    const rows = await frame({}, 7, width);
    // The last bar ends past the gutter: its own gap, then the HUD's GUTTER cells.
    expect(rows[2]?.trimEnd().length).toBe(width - GUTTER - 1);
    const left = rows[1]?.indexOf("DESIGN") ?? -1;
    expect(left).toBeGreaterThan(width / 2);
    expect(rows[2]?.indexOf("█", left - 1)).toBe(left);
    expect(rows[4]?.indexOf(`RIG v${VERSION}`)).toBe(left);
  });

  test("no plan shows the five stages waiting", async () => {
    const rows = await frame({ tasks: [] });
    expect(rows.join("\n")).not.toMatch(/TODO|no plan yet/);
    expect(rows[1]).toContain("DESIGN ○");
    expect(rows[1]).toContain("PERF ○");
  });

  test("the compact line names the current task's stage", async () => {
    const tasks: PlanEntry[] = [{ content: "arch: split the helper", status: "in_progress" }];
    const [line] = await frame({ tasks, compact: true }, 1);
    expect(line).toContain("todo 0/1 · ARCH · split the helper");
  });

  test("the todo strip is hidden when under 26 columns are left", async () => {
    expect((await frame({}, 7, 200)).join("\n")).toContain("DESIGN");
    expect((await frame({}, 7, 56)).join("\n")).not.toContain("DESIGN");
  });

  test("observerBand clips a long model name before the elapsed time is", () => {
    const long = {
      ...initialObserver("s1"),
      status: "online" as const,
      model: "An-Extremely-Long-Model-Name-For-A-Local-Runner",
      updatedAt: NOW - 12_000,
    };
    expect(observerBand(long, NOW, undefined, undefined, 20)).toMatch(/…\s·\s12s$/);
  });

  test("observerBand clips a long stopped reason to its room", () => {
    const stopped = { phase: "stopped" as const, reason: "x".repeat(200) };
    const band = observerBand(initialObserver("s1"), NOW, stopped, undefined, 30);
    expect(band.length).toBeLessThanOrEqual(30);
    expect(band).toMatch(/^stopped: x+…$/);
  });

  test("unknown spend shows nothing, and no time", async () => {
    const text = (await frame({ cost: undefined })).join("\n");
    expect(text).not.toContain("$");
    expect(text).not.toContain(" in 12m");
  });

  test("compact is one line: turn, context, limits, the plan's count and current task", async () => {
    const rows = await frame({ compact: true }, 2);
    expect(rows[0]?.trimEnd()).toBe(
      `${" ".repeat(GUTTER)}TURN 02 · CTX 38% · 5h 38% · wk 12% · Fable 61% · todo 1/3 · Implement the strip`,
    );
    expect(rows[1]?.trim()).toBe("");
  });

  test("compact with every task done shows the count and no task", async () => {
    const done: PlanEntry[] = [1, 2, 3].map((n) => ({ content: `step ${n}`, status: "completed" }));
    const row = (await frame({ compact: true, tasks: done }, 1))[0] ?? "";
    expect(row.trimEnd()).toEndWith("todo 3/3");
  });

  test("compact with no plan has no todo; a long task is clipped to the width", async () => {
    const none = (await frame({ compact: true, tasks: [] }, 1))[0] ?? "";
    expect(none).not.toContain("todo");
    const long = (
      await frame(
        { compact: true, tasks: [{ content: "x".repeat(200), status: "pending" }] },
        1,
        100,
      )
    )[0];
    expect(long).toContain("todo 0/1 · x");
    expect(long).toContain("…");
  });

  test("compact shows 5h and wk placeholders before the first answer, none on an API key", async () => {
    const before = (await frame({ compact: true, limits: undefined }, 1))[0];
    expect(before).toContain("CTX 38% · 5h — · wk —");
    const apiKey = (await frame({ compact: true, limits: { models: [], available: false } }, 1))[0];
    expect(apiKey).not.toContain("5h");
    expect(apiKey).not.toContain("wk");
  });

  test("the spend cell fits its longest readings without an ellipsis", async () => {
    const long = (
      await frame({ cost: { amount: 12.4, currency: "USD" }, since: NOW - 65 * 60_000 })
    ).join("\n");
    expect(long).toContain("$12.40 in 1h05");
    const short = (await frame({ since: NOW - (4 * 60 + 12) * 1000 })).join("\n");
    expect(short).toContain("$0.42 in 4m 12s");
  });

  test("three limit columns, RESETS and the todo strip fit a 156-column band", async () => {
    const text = (await frame({}, 7, 156)).join("\n");
    for (const s of ["5H", "WEEK", "FABLE", "RESETS", "DSGN"]) expect(text).toContain(s);
  });

  test("unknown percent reads 0% over an empty bar", async () => {
    const rows = await frame({ percent: undefined });
    for (const r of bigDigits("0")) expect(rows.join("\n")).toContain(r);
    expect(rows[4]).toContain(`${bigDigits("0")[2]} %`);
    expect(rows[3]).toContain("░".repeat(14));
    expect((await frame({ percent: undefined, compact: true }, 2))[0]).toContain("CTX 0%");
  });
});

describe("TURN in big digits", () => {
  test("the turn's digit rows sit under TURN, in the you colour; the column widens to fit", async () => {
    const setup = await mount({ turn: 7 });
    const rows = setup.captureCharFrame().split("\n");
    const digits = bigDigits("07");
    for (let i = 0; i < 3; i++)
      expect(rows[2 + i]?.slice(GUTTER, CONTEXT_AT)).toBe(`${digits[i]}   `);
    expect(rows[1]?.indexOf("TURN")).toBe(GUTTER);
    expect(rows[1]?.indexOf("CONTEXT")).toBe(CONTEXT_AT);
    expect(spanAt(setup, 2, GUTTER)?.fg.toInts()).toEqual(ints(theme.you));
  });

  test("a three-digit turn widens the column further", async () => {
    const rows = await frame({ turn: 123 });
    expect(rows[1]?.indexOf("CONTEXT")).toBe(GUTTER + (bigDigits("123")[0]?.length ?? 0) + 3);
  });
});

describe("pace tick and colours", () => {
  /** 5H resetting in 2.5 h: half its window gone, so the tick is at cell 7 of 14. */
  const paced = (percent: number, resetsAt: number | null = NOW + 2.5 * HOUR): Limits => ({
    fiveHour: { percent, ...(resetsAt === null ? {} : { resetsAt }) },
    week: { percent: 12 },
    models: [],
    available: true,
  });
  const fiveAt = (rows: string[]) => rows[1]?.indexOf("5H") ?? -1;

  test("a bright tick replaces the bar cell at the elapsed share", async () => {
    const setup = await mount({ limits: paced(20) });
    const rows = setup.captureCharFrame().split("\n");
    const at = fiveAt(rows);
    expect(rows[3]?.slice(at, at + 14)).toBe("███░░░░│░░░░░░");
    const tick = spanAt(setup, 3, at + 7);
    expect(tick?.text).toBe("│");
    expect(tick?.fg.toInts()).toEqual(ints(theme.fg));
    expect((tick?.attributes ?? 0) & TextAttributes.BOLD).toBeTruthy();
  });

  test("a tick over a filled cell still draws the tick", async () => {
    const rows = await frame({ limits: paced(80) });
    const at = fiveAt(rows);
    expect(rows[3]?.slice(at, at + 14)).toBe("███████│███░░░");
  });

  test("the week and a model pace against seven days", async () => {
    const limits: Limits = {
      week: { percent: 10, resetsAt: NOW + 3.5 * 24 * HOUR },
      models: [{ name: "Fable", percent: 10, resetsAt: NOW + 7 * 24 * HOUR - 1 }],
      available: true,
    };
    const rows = await frame({ limits });
    const week = rows[1]?.indexOf("WEEK") ?? -1;
    const fable = rows[1]?.indexOf("FABLE") ?? -1;
    expect(rows[3]?.slice(week, week + 14)).toBe("█░░░░░░│░░░░░░");
    expect(rows[3]?.slice(fable, fable + 14)).toBe("│░░░░░░░░░░░░░");
  });

  test("colours by points over the tick: at or under, up to 10, up to 20, beyond, and 90%", async () => {
    const tone = async (percent: number, resetsAt?: number) => {
      const setup = await mount({ limits: paced(percent, resetsAt) });
      const at = fiveAt(setup.captureCharFrame().split("\n"));
      return [spanAt(setup, 2, at)?.fg.toInts(), spanAt(setup, 3, at)?.fg.toInts()];
    };
    const both = (hex: string) => [ints(hex), ints(hex)];
    expect(await tone(50)).toEqual(both(theme.claude));
    expect(await tone(60)).toEqual(both(theme.tool));
    expect(await tone(70)).toEqual(both(theme.orange));
    expect(await tone(71)).toEqual(both(theme.danger));
    // 4.9 h gone (pace 98%): 92% is under the tick but danger regardless.
    expect(await tone(92, NOW + 0.1 * HOUR)).toEqual(both(theme.danger));
  });

  test("no tick and limitTone colours without a reset, past it, or beyond the window", async () => {
    for (const resetsAt of [null, NOW - HOUR, NOW + 6 * HOUR]) {
      const setup = await mount({ limits: paced(60, resetsAt) });
      const rows = setup.captureCharFrame().split("\n");
      const at = fiveAt(rows);
      expect(rows[3]?.slice(at, at + 14)).not.toContain("│");
      expect(spanAt(setup, 2, at)?.fg.toInts()).toEqual(ints(theme.tool));
      expect(spanAt(setup, 3, at)?.fg.toInts()).toEqual(ints(theme.tool));
    }
  });

  test("compact readings take the pace colours", async () => {
    const setup = await mount({ limits: paced(70), compact: true }, 1);
    const [line] = setup.captureCharFrame().split("\n");
    expect(line).toContain("5h 70% · wk 12%");
    const at = line?.indexOf("70%") ?? -1;
    expect(spanAt(setup, 0, at)?.fg.toInts()).toEqual(ints(theme.orange));
  });

  test("compact keeps leaving out a 5H the account does not report", async () => {
    const [line] = await frame(
      { compact: true, limits: { week: { percent: 5 }, models: [], available: true } },
      1,
    );
    expect(line).not.toContain("5h");
    expect(line).toContain("wk 5%");
  });
});

describe("RESETS column", () => {
  const now = new Date(2026, 10, 13, 12, 0).getTime();
  const timed: Limits = {
    fiveHour: { percent: 38, resetsAt: now + 3 * HOUR },
    week: { percent: 12, resetsAt: new Date(2026, 10, 17, 4, 0).getTime() },
    models: [{ name: "Fable", percent: 61 }],
    available: true,
  };

  test("one row per limit column: name, the reset moment and time left; a dash when unknown", async () => {
    const rows = await frame({ now, since: now - 12 * 60_000, limits: timed });
    const at = rows[1]?.indexOf("RESETS") ?? -1;
    expect(at).toBeGreaterThan(rows[1]?.indexOf("FABLE") ?? Infinity);
    expect(rows[2]?.slice(at).trimEnd()).toStartWith("5h     3pm · 3h");
    expect(rows[3]?.slice(at).trimEnd()).toStartWith("week   Tue 4am · 3d");
    expect(rows[4]?.slice(at).trimEnd()).toStartWith("fable  —");
  });

  test("only the limit columns shown get a row", async () => {
    const max: Limits = { week: timed.week, models: timed.models, available: true };
    const rows = await frame({ now, since: now - 12 * 60_000, limits: max }, 7, 150);
    expect(rows[1]).not.toContain("5H");
    const at = rows[1]?.indexOf("RESETS") ?? -1;
    expect(rows[2]?.slice(at)).toStartWith("week   Tue 4am · 3d");
    expect(rows[3]?.slice(at)).toStartWith("fable  —");
    expect(rows[4]?.slice(at, at + 10).trim()).toBe("");
  });

  test("before limits are known, the columns read no data and RESETS dashes", async () => {
    const rows = await frame({ limits: undefined });
    expect(rows[1]).toMatch(/5H\s+WEEK\s+RESETS/);
    expect(rows[2]).toMatch(/5h\s+—/);
    expect(rows[3]).toMatch(/week\s+—/);
  });
});
