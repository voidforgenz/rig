import { describe, expect, test } from "bun:test";
import { RGBA } from "@opentui/core";
import { testRender } from "@opentui/solid";
import { batch, createRoot, createSignal } from "solid-js";
import { TICKER_MIN_WIDTH } from "../../../../src/persist/layout.ts";
import { initialTranscript, type TranscriptItem } from "../../../../src/state/transcript.ts";
import { bubbleTime } from "../../../../src/text/format.ts";
import {
  createCounter,
  FOOT_ROWS,
  footSince,
  PanelFoot,
  scoreDigits,
  sessionClock,
  TickerFoot,
} from "../../../../src/ui/input/feet.tsx";
import { FLASH_FRAMES } from "../../../../src/ui/theme/motion.ts";
import { GUTTER } from "../../../../src/ui/theme/spacing.ts";
import { createTheme } from "../../../../src/ui/theme/theme.ts";
import { ThemeContext } from "../../../../src/ui/theme/theme-context.ts";
import { turnLightColour } from "../../../../src/ui/theme/turn-light.ts";
import { SID } from "../../../support/ui.tsx";

const theme = createTheme("dark", "truecolor");
const ints = (hex: string) => RGBA.fromHex(hex).toInts();

describe("scoreDigits", () => {
  test("six digits, zero-padded, capped", () => {
    expect(scoreDigits(6)).toBe("000006");
    expect(scoreDigits(1234567)).toBe("999999");
  });
});

describe("sessionClock", () => {
  test("MM:SS under an hour, H:MM:SS after", () => {
    expect(sessionClock(192_000)).toBe("03:12");
    expect(sessionClock(3_725_000)).toBe("1:02:05");
    expect(sessionClock(0)).toBe("00:00");
  });
});

describe("footSince", () => {
  const user: TranscriptItem = { kind: "user", key: "u1", text: "hi" } as TranscriptItem;
  test("the first prompt's time on a live session", () => {
    const tr = { ...initialTranscript(SID), items: [user], times: { u1: { startedAt: 5_000 } } };
    expect(footSince(tr as never, 9_000)).toBe(5_000);
  });
  test("readyAt on a resumed one (items without times)", () => {
    const tr = { ...initialTranscript(SID), items: [user] };
    expect(footSince(tr, 9_000)).toBe(9_000);
  });
  test("undefined on an empty one", () => {
    expect(footSince(initialTranscript(SID), 9_000)).toBeUndefined();
  });
});

const draw = async (node: () => unknown, width = 24) => {
  const setup = await testRender(
    () => (
      <ThemeContext.Provider value={theme}>
        <box flexDirection="column" width={width}>
          {node() as never}
        </box>
      </ThemeContext.Provider>
    ),
    { width, height: FOOT_ROWS },
  );
  await setup.renderOnce();
  const spans = setup.captureSpans().lines;
  const span = (row: number, text: string) => spans[row]?.spans.find((s) => s.text.includes(text));
  return { lines: setup.captureCharFrame().split("\n"), spans, span };
};

describe("TickerFoot", () => {
  test("a raised box: blank, 1UP / TOOLS, digits and N failed, tool calls, blank; then the stripe", async () => {
    const { lines, span } = await draw(() => (
      <TickerFoot tools={6} failed={0} flashing={false} width={24} light={theme.border} />
    ));
    expect(lines[0]?.trim()).toBe("");
    expect(lines[1]).toMatch(/1UP all-time\s+TOOLS/);
    expect(lines[2]).toMatch(/000006\s+0 failed\s*$/);
    expect(lines[3]).toMatch(/^\s+tool calls\s*$/);
    expect(lines[4]?.trim()).toBe("");
    expect(lines[5]).toBe("╱".repeat(24));
    expect(span(1, "1UP")?.fg.toInts()).toEqual(ints(theme.you));
    expect(span(1, "TOOLS")?.fg.toInts()).toEqual(ints(theme.muted));
    expect(span(2, "000006")?.fg.toInts()).toEqual(ints(theme.tool));
    expect(span(2, "failed")?.fg.toInts()).toEqual(ints(theme.claude));
    expect(span(3, "tool calls")?.fg.toInts()).toEqual(ints(theme.muted));
    expect(span(2, "000006")?.bg.toInts()).toEqual(ints(theme.raised));
    expect(span(5, "╱")?.fg.toInts()).toEqual(ints(theme.border));
  });

  test("the labels carry hints: all-time under the 1UP, now beside TOOLS", async () => {
    const { lines, span } = await draw(
      () => <TickerFoot tools={6} failed={0} flashing={false} width={30} light={theme.border} />,
      30,
    );
    expect(lines[1]).toMatch(/1UP all-time\s+TOOLS now/);
    expect(span(1, "all-time")?.fg.toInts()).toEqual(ints(theme.subtle));
    expect(span(1, "now")?.fg.toInts()).toEqual(ints(theme.subtle));
    expect(span(1, "1UP")?.fg.toInts()).toEqual(ints(theme.you));
  });

  test("a narrow foot drops the right hint first, then the left", async () => {
    const at = async (width: number) =>
      (
        await draw(
          () => (
            <TickerFoot tools={6} failed={0} flashing={false} width={width} light={theme.border} />
          ),
          width,
        )
      ).lines[1] ?? "";
    expect(await at(24)).toMatch(/1UP all-time\s+TOOLS\s*$/);
    expect(await at(18)).toMatch(/1UP\s+TOOLS\s*$/);
  });

  test("the stripe is one colour: the turn light's, whole width", async () => {
    for (const actor of ["idle", "you", "tool", "claude"] as const) {
      const light = turnLightColour(theme, actor);
      const { spans } = await draw(() => (
        <TickerFoot tools={6} failed={0} flashing={false} width={24} light={light} />
      ));
      const runs = spans[5]?.spans.filter((x) => x.text.includes("╱")) ?? [];
      expect(runs.length).toBeGreaterThan(0);
      for (const r of runs) expect(r.fg.toInts()).toEqual(ints(light));
    }
  });

  test("at the minimum ticker width the score and the count keep a cell apart", async () => {
    for (const failed of [0, 12, 10]) {
      const width = TICKER_MIN_WIDTH - 2 * GUTTER;
      const { lines } = await draw(
        () => (
          <TickerFoot
            tools={120}
            failed={failed}
            flashing={false}
            width={width}
            light={theme.border}
          />
        ),
        width,
      );
      expect(lines[2]).toMatch(new RegExp(`000120 +${failed}\\b`));
    }
  });

  test("failures in danger; a flash turns the box warnBand", async () => {
    const { span } = await draw(() => (
      <TickerFoot tools={6} failed={2} flashing width={24} light={theme.border} />
    ));
    expect(span(2, "2 failed")?.fg.toInts()).toEqual(ints(theme.danger));
    expect(span(2, "000006")?.bg.toInts()).toEqual(ints(theme.warnBand));
  });
});

describe("PanelFoot", () => {
  test("the panel foot's stripe takes the same light", async () => {
    const { span } = await draw(
      () => (
        <PanelFoot
          clock="00:01"
          added={0}
          removed={0}
          since={undefined}
          flashing={false}
          width={40}
          light={theme.tool}
        />
      ),
      40,
    );
    expect(span(5, "╱")?.fg.toInts()).toEqual(ints(theme.tool));
  });

  test("TIME / LINES, the clock and +a −r, since <time>", async () => {
    const since = new Date(2026, 10, 14, 9, 30).getTime();
    const { lines, span } = await draw(
      () => (
        <PanelFoot
          clock="03:12"
          added={12}
          removed={3}
          since={since}
          flashing={false}
          width={40}
          light={theme.border}
        />
      ),
      40,
    );
    expect(lines[1]).toMatch(/TIME\s+LINES/);
    expect(lines[2]).toMatch(/03:12\s+\+12 −3/);
    expect(lines[3]).toContain(`since ${bubbleTime(since, undefined)}`);
    expect(lines[5]).toBe("╱".repeat(40));
    expect(span(1, "TIME")?.fg.toInts()).toEqual(ints(theme.claude));
    expect(span(1, "LINES")?.fg.toInts()).toEqual(ints(theme.muted));
    expect(span(2, "03:12")?.fg.toInts()).toEqual(ints(theme.you));
    expect(span(2, "+12")?.fg.toInts()).toEqual(ints(theme.claude));
    expect(span(2, "−3")?.fg.toInts()).toEqual(ints(theme.danger));
  });
});

describe("createCounter", () => {
  const counter = (motion: boolean) =>
    createRoot(() => {
      const [value, setValue] = createSignal(0);
      const [tick, setTick] = createSignal(0);
      const [key, setKey] = createSignal("a");
      const c = createCounter(value, tick, () => motion, key);
      return { c, setValue, setTick, setKey };
    });

  test("with motion a rise counts up through intermediate values and flashes", () => {
    const { c, setValue, setTick } = counter(true);
    expect(c.shown()).toBe(0);
    setValue(6);
    expect(c.shown()).toBe(0);
    expect(c.flashing()).toBe(true);
    expect(c.running()).toBe(true);
    setTick(3);
    expect(c.shown()).toBeGreaterThan(0);
    expect(c.shown()).toBeLessThan(6);
    setTick(FLASH_FRAMES);
    expect(c.flashing()).toBe(false);
    expect(c.shown()).toBe(6);
    expect(c.running()).toBe(false);
  });

  test("without motion the new value shows at once, with no flash", () => {
    const { c, setValue } = counter(false);
    setValue(6);
    expect(c.shown()).toBe(6);
    expect(c.flashing()).toBe(false);
    expect(c.running()).toBe(false);
  });

  test("a new key (another session) shows its value at once", () => {
    const { c, setValue, setKey } = counter(true);
    batch(() => {
      setKey("b");
      setValue(40);
    });
    expect(c.shown()).toBe(40);
    expect(c.flashing()).toBe(false);
  });
});
