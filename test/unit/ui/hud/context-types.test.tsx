import { describe, expect, test } from "bun:test";
import { RGBA } from "@opentui/core";
import { testRender } from "@opentui/solid";
import type { Limits } from "../../../../src/state/usage.ts";
import {
  TYPE_TONE,
  typeColumns,
  typeFill,
  typeSplit,
  typesWidth,
} from "../../../../src/ui/hud/context-types.tsx";
import { Hud } from "../../../../src/ui/hud/hud.tsx";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";

const theme = createTheme("dark", "truecolor");
const NOW = 10_000_000;
const limits: Limits = {
  fiveHour: { percent: 38, resets: "3pm" },
  week: { percent: 12, resets: "Mon" },
  models: [{ name: "Fable", percent: 61, resets: "Mon" }],
  available: true,
};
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

async function mount(props: Partial<Parameters<typeof Hud>[0]> = {}, width = 220) {
  const hudProps: Parameters<typeof Hud>[0] = {
    turn: 2,
    percent: 38,
    cost: { amount: 0.4249, currency: "USD" },
    since: NOW - 12 * 60_000,
    now: NOW,
    limits,
    breakdown,
    tasks: [{ content: "Implement the strip", status: "in_progress" }],
    compact: false,
  };
  Object.assign(hudProps, props);
  const setup = await testRender(
    () => (
      <ThemeContext.Provider value={theme}>
        <Hud {...hudProps} />
      </ThemeContext.Provider>
    ),
    { width, height: props.compact ? 2 : 7 },
  );
  await setup.renderOnce();
  return setup;
}
async function frame(props: Partial<Parameters<typeof Hud>[0]> = {}, width = 220) {
  return (await mount(props, width)).captureCharFrame().split("\n");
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
const text = (lines: string[]) => lines.join("\n");

describe("type bar maths", () => {
  test("fill is the share of the total, at least one cell for a non-zero group", () => {
    expect(typeFill(50, 100)).toBe(4);
    expect(typeFill(100, 100)).toBe(8);
    expect(typeFill(1, 1000)).toBe(1);
    expect(typeFill(0, 100)).toBe(0);
  });
  test("groups land in the 2x3 grid with compact counts", () => {
    const cols = typeColumns(breakdown);
    expect(cols.map((c) => c.map((x) => x.label))).toEqual([
      ["msgs", "system", "tools"],
      ["memory", "skills", "buffer"],
    ]);
    expect(cols[0]?.map((x) => x.tokens)).toEqual(["25k", "6k", "4k"]);
    expect(cols[1]?.map((x) => x.tokens)).toEqual(["4k", "1k", "33k"]);
    expect(cols[0]?.[0]?.filled).toBe(3); // 25000 / 73200 * 8
    expect(cols[1]?.[1]?.filled).toBe(0 + 1); // 1200 rounds to 0, held to one
    expect(cols[1]?.[2]?.filled).toBe(4); // 33000 / 73200 * 8
  });
  test("the buffer counts toward the total: a dominant buffer shrinks the other bars", () => {
    const heavy = { ...breakdown, groups: { ...breakdown.groups, buffer: 400_000 } };
    const cols = typeColumns(heavy);
    expect(cols[1]?.[2]?.filled).toBe(7); // 400000 / 473200 * 8 = 6.76
    expect(cols[0]?.[0]?.filled).toBe(1); // 25000 / 473200 * 8 = 0.42, held to one
  });
  test("a count just under a million stays four cells", () => {
    const edge = { ...breakdown, groups: { ...breakdown.groups, messages: 999_600 } };
    expect(typeColumns(edge)[0]?.[0]?.tokens).toBe("999k");
  });
  test("counts over a million read 1.2m", () => {
    const big = { ...breakdown, groups: { ...breakdown.groups, messages: 1_200_000 } };
    expect(typeColumns(big)[0]?.[0]?.tokens).toBe("1.2m");
  });
  test("all-zero groups draw nothing", () => {
    const zero = {
      ...breakdown,
      groups: {
        ...breakdown.groups,
        messages: 0,
        system: 0,
        tools: 0,
        memory: 0,
        skills: 0,
        buffer: 0,
      },
    };
    expect(typeColumns(zero)).toEqual([]);
  });
});

describe("typeSplit: the TOKENS bar's cells by group", () => {
  const zero = { messages: 0, system: 0, tools: 0, memory: 0, skills: 0, buffer: 0 };
  test("shares of the total in grid order; a small group still gets one cell", () => {
    expect(typeSplit(breakdown.groups, 14)).toEqual([
      { group: "messages", cells: 4 },
      { group: "system", cells: 1 },
      { group: "tools", cells: 1 },
      { group: "memory", cells: 1 },
      { group: "skills", cells: 1 },
      { group: "buffer", cells: 6 },
    ]);
  });
  test("an even split, and empty groups get no run", () => {
    expect(typeSplit({ ...zero, messages: 7_000, tools: 7_000 }, 14)).toEqual([
      { group: "messages", cells: 7 },
      { group: "tools", cells: 7 },
    ]);
  });
  test("the one-cell floor is paid for by the biggest group", () => {
    const heavy = { ...breakdown.groups, buffer: 400_000 };
    expect(typeSplit(heavy, 14).find((r) => r.group === "buffer")?.cells).toBe(9);
  });
  test("cells always add up to the bar", () => {
    for (const groups of [
      breakdown.groups,
      { ...zero, messages: 1 },
      { ...zero, messages: 10, system: 10, tools: 10 },
      { ...breakdown.groups, skills: 333_333, memory: 1 },
    ]) {
      expect(typeSplit(groups, 14).reduce((n, r) => n + r.cells, 0)).toBe(14);
    }
  });
  test("all-zero groups give nothing", () => {
    expect(typeSplit(zero, 14)).toEqual([]);
  });
  test("fewer cells than groups keeps the biggest groups, one cell each", () => {
    expect(typeSplit(breakdown.groups, 3)).toEqual([
      { group: "messages", cells: 1 },
      { group: "system", cells: 1 },
      { group: "buffer", cells: 1 },
    ]);
    expect(typeSplit(breakdown.groups, 0)).toEqual([]);
  });
  test("each group has its own colour, none of them danger", () => {
    const tones = Object.values(TYPE_TONE);
    expect(new Set(tones).size).toBe(6);
    expect(tones).not.toContain("danger");
  });
});

describe("the grid in the HUD", () => {
  test("header and the first row, drawn in full", async () => {
    const lines = text(await frame());
    expect(lines).toContain("CONTEXT BY TYPE");
    expect(lines).toContain("msgs   ███░░░░░ 25k   memory █░░░░░░░ 4k");
    expect(lines).toContain("system █░░░░░░░ 6k");
    expect(lines).toContain("buffer ████░░░░ 33k");
    expect(lines).toContain("skills █░░░░░░░ 1k");
  });
  test("each row's bar is drawn in its group's colour, the TOKENS bar's legend", async () => {
    const setup = await mount();
    const rows = setup.captureCharFrame().split("\n");
    for (const [label, group] of [
      ["msgs", "messages"],
      ["system", "system"],
      ["tools", "tools"],
      ["memory", "memory"],
      ["skills", "skills"],
      ["buffer", "buffer"],
    ] as const) {
      const y = rows.findIndex((r) => new RegExp(`\\b${label} +█`).test(r));
      const x = (rows[y] ?? "").search(new RegExp(`\\b${label} +█`)) + 7;
      expect(spanAt(setup, y, x)?.fg.toInts()).toEqual(ints(theme[TYPE_TONE[group]]));
    }
  });
  // 40 todo columns + the left block (42 for TURN 02 / 38%) + 3 limit columns (51).
  const BASE = 40 + 42 + 51;
  const FULL = BASE + typesWidth(2);
  const ONE = BASE + typesWidth(1);
  /** RESETS beside three limit columns. */
  const RESETS = 23;
  test("RESETS gives way to the whole grid, and both show with room for both", async () => {
    let out = text(await frame({}, FULL + RESETS));
    expect(out).toContain("RESETS");
    expect(out).toContain("memory");
    for (const width of [FULL + RESETS - 1, FULL]) {
      out = text(await frame({}, width));
      expect(out).not.toContain("RESETS");
      expect(out).toContain("msgs");
      expect(out).toContain("memory");
      expect(out).toContain("5H");
      expect(out).toContain("FABLE");
    }
  });
  test("a 5H the account doesn't have gives way next, before any of the grid", async () => {
    const { fiveHour: _, ...max } = limits;
    let out = text(await frame({ limits: max }, FULL));
    expect(out).toContain("n/a on Max");
    out = text(await frame({ limits: max }, FULL - 1));
    expect(out).not.toContain("n/a on Max");
    expect(out).toContain("memory");
    expect(out).toContain("WEEK");
    expect(out).toContain("FABLE");
  });
  test("then the second column, then the grid, with the limits that have data intact", async () => {
    let out = text(await frame({}, FULL - 1));
    expect(out).toContain("msgs");
    expect(out).not.toContain("memory");
    out = text(await frame({}, ONE));
    expect(out).toContain("CONTEXT BY TYPE");
    out = text(await frame({}, ONE - 1));
    expect(out).not.toContain("CONTEXT BY TYPE");
    expect(out).toContain("5H");
    expect(out).toContain("FABLE");
  });
  test("without a reading RESETS stays at the same width", async () => {
    expect(text(await frame({ breakdown: undefined }, FULL))).toContain("RESETS");
  });
  test("grid hidden: a key of the biggest groups sits under the bar, spend beside the counts", async () => {
    const setup = await mount({ used: 40_000, size: 1_000_000 }, ONE - 1);
    const rows = setup.captureCharFrame().split("\n");
    expect(rows.join("\n")).not.toContain("CONTEXT BY TYPE");
    expect(rows[2]).toContain("40K/1M $0.42");
    // 38% fills 5 cells: every group drawn is named, in bar order, over the empty row under the limits.
    expect(rows[4]).toContain("■msgs ■sys ■tools ■mem ■buf");
    expect(rows.join("\n")).not.toContain("in 12m");
    const x = rows[4]?.indexOf("■buf") ?? -1;
    expect(spanAt(setup, 4, x)?.fg.toInts()).toEqual(ints(theme[TYPE_TONE.buffer]));
    const m = rows[4]?.indexOf("■msgs") ?? -1;
    expect(spanAt(setup, 4, m)?.fg.toInts()).toEqual(ints(theme[TYPE_TONE.messages]));
  });
  test("grid hidden on a fuller context: all six colours are named", async () => {
    const rows = await frame({ used: 40_000, size: 1_000_000, percent: 72 }, ONE - 1);
    expect(rows[4]).toContain("■msgs ■sys ■tools ■mem ■skills ■buf");
  });
  test("grid hidden with no limit columns: the key keeps to the tail", async () => {
    const rows = await frame(
      { used: 40_000, size: 1_000_000, limits: { models: [], available: false } },
      42 + 40,
    );
    expect(rows[4]).toContain("■msgs ■sys ■tools");
    expect(rows[4]).not.toContain("■mem");
  });
  test("grid hidden with no reading: spend stays under the bar, no key", async () => {
    const rows = await frame({ used: 40_000, size: 1_000_000, breakdown: undefined }, ONE - 1);
    expect(rows[4]).toContain("$0.42 in 12m");
    expect(rows.join("\n")).not.toContain("■");
  });
  test("with the grid shown there is no key and spend stays under the bar", async () => {
    const rows = await frame({ used: 40_000, size: 1_000_000 });
    expect(rows[4]).toContain("$0.42 in 12m");
    expect(rows.join("\n")).not.toContain("■");
  });
  test("hidden without a breakdown, on a local tab, and compact", async () => {
    expect(text(await frame({ breakdown: undefined }))).not.toContain("CONTEXT BY TYPE");
    expect(text(await frame({ local: true }))).not.toContain("CONTEXT BY TYPE");
    expect(text(await frame({ compact: true }))).not.toContain("CONTEXT BY TYPE");
  });
  test("hidden when the groups sum to zero", async () => {
    const zero = {
      ...breakdown,
      groups: { messages: 0, system: 0, tools: 0, memory: 0, skills: 0, buffer: 0 },
    };
    expect(text(await frame({ breakdown: zero }))).not.toContain("CONTEXT BY TYPE");
  });
  test("shows on an API-key session that has a breakdown", async () => {
    const out = text(
      await frame({ limits: { models: [], available: false, week: { percent: 0 } } }),
    );
    expect(out).toContain("CONTEXT BY TYPE");
  });
});
