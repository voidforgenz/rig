import { describe, expect, test } from "bun:test";
import { fitHint, highlightRange } from "../../../../src/ui/input/input-block.tsx";
import { mountApp, SID } from "../../../support/ui.tsx";

test("input highlight ranges skip the newlines before them", () => {
  expect(highlightRange("/do x", { start: 0, end: 3 })).toEqual({ start: 0, end: 3 });
  expect(highlightRange("a\nb /do", { start: 4, end: 7 })).toEqual({ start: 3, end: 6 });
  expect(highlightRange("a\n\n/do", { start: 3, end: 6 })).toEqual({ start: 1, end: 4 });
});

const finished = [
  { type: "user_prompt", sessionId: SID, text: "go" },
  {
    type: "message_chunk",
    sessionId: SID,
    role: "agent",
    messageId: "a1",
    text: "Done.\n\nYour move:\n1. Run it",
  },
  { type: "turn_end", sessionId: SID, stopReason: "end_turn" },
] as const;

const parts = [
  { text: "a", drop: 3 },
  { text: "bb", drop: 1 },
  { text: "ccc", drop: 2 },
];

describe("fitHint", () => {
  test("keeps everything that fits, drops lowest drop order first, never a partial", () => {
    expect(fitHint(parts, 20)).toBe("a · bb · ccc");
    expect(fitHint(parts, 11)).toBe("a · ccc");
    expect(fitHint(parts, 3)).toBe("a");
    expect(fitHint(parts, 0)).toBe("");
  });
});

describe("input hint at narrow widths", () => {
  /** The input footer: the HUD above also names the model, so take the last line that does. */
  const footer = (frame: string) => frame.split("\n").findLast((l) => l.includes("Opus 5.5")) ?? "";

  for (const width of [80, 120]) {
    test(`${width} cols: whole segments, a space before the model label, ends on the mode chip`, async () => {
      const { frame } = await mountApp({ width, height: 40, events: [] });
      const line = footer(await frame());
      expect(line).toMatch(
        /esc cancel(?: · shift\+enter newline)?(?: · tab switch)? +\S*\s*Opus 5\.5 · Manual/,
      );
      expect(line).toMatch(/\S {1,}Opus 5\.5 · Manual/);
      expect(line).not.toMatch(/shift\+e(?!nter newline)/);
      expect(line).not.toMatch(/tab s(?!witch)/);
    });

    test(`${width} cols with ctrl+y: your move and esc cancel survive whole`, async () => {
      const { frame, pressEsc } = await mountApp({ width, height: 40, events: [...finished] });
      pressEsc();
      const line = footer(await frame());
      expect(line).toContain("ctrl+y your move · esc cancel");
      expect(line).toMatch(/\S {1,}Opus 5\.5 · Manual/);
      expect(line).not.toMatch(/shift\+e(?!nter newline)/);
      expect(line).not.toMatch(/tab s(?!witch)/);
    });
  }

  test("idle at 80 cols the footer ends on the model and mode, 4 cells in from the thread edge", async () => {
    const { frame } = await mountApp({ width: 80, height: 40, events: [] });
    expect(footer(await frame())).toMatch(/Opus 5\.5 · Manual {4}$/);
  });

  test("the mode is plain text in its risk colour, with no fill", async () => {
    const { frame, setup, theme } = await mountApp({ width: 80, height: 40, events: [] });
    await frame();
    const span = setup
      .captureSpans()
      .lines.flatMap((l) => l.spans)
      .findLast((s) => s.text.includes("Manual"));
    const hex = (c: { buffer: ArrayLike<number> } | undefined) =>
      c
        ? `#${[0, 1, 2].map((i) => (c.buffer[i] ?? 0).toString(16).padStart(2, "0")).join("")}`
        : "";
    expect(hex(span?.bg)).toBe(theme.raised);
    expect(hex(span?.fg)).toBe(theme.muted);
  });

  test("150 cols with the ticker and a 52-col panel: the tray hint keeps whole segments only", async () => {
    const { frame, pressEsc } = await mountApp({
      width: 150,
      height: 45,
      layout: { panelWidth: 52, tickerWidth: 26, collapsed: [] },
      events: [...finished],
    });
    pressEsc();
    const line = footer(await frame());
    // The thread column only: past the ticker and its edge (27), up to the panel's edge, which gave way to 51.
    const thread = line.slice(27, 150 - 51);
    expect(thread).toMatch(/\S {1,}Opus 5\.5 · Manual/);
    const hint = (thread.split("Opus 5.5")[0] ?? "").trim();
    const whole = ["ctrl+y your move", "esc cancel", "shift+enter newline", "tab switch"];
    expect(hint).toContain("ctrl+y your move");
    for (const segment of hint.split(" · ")) expect(whole).toContain(segment);
  });

  test("a wide terminal shows every segment", async () => {
    const { frame } = await mountApp({ width: 160, height: 40, events: [] });
    expect(footer(await frame())).toContain("esc cancel · shift+enter newline · tab switch");
  });
});
