import { describe, expect, test } from "bun:test";
import {
  arrivalBand,
  COUNT_FRAMES,
  countUp,
  ease,
  FRAME_MS,
  fadeRuns,
  frameRate,
  lane,
  noteArrivals,
  pulse,
  revealed,
  shimmer,
} from "../../../../src/ui/theme/motion.ts";
import { createTheme, nearest256 } from "../../../../src/ui/theme/theme.ts";

const none = { running: false, waitingOnYou: false, animating: false, counting: false };
const dark = createTheme("dark", "truecolor");
const dark256 = createTheme("dark", "256");

describe("frameRate", () => {
  test("motion runs the 90 ms clock for running, waiting and animating", () => {
    const fps = 1000 / FRAME_MS;
    expect(frameRate({ ...none, running: true, motion: true })).toBe(fps);
    expect(frameRate({ ...none, waitingOnYou: true, motion: true })).toBe(fps);
    expect(frameRate({ ...none, animating: true, motion: true })).toBe(fps);
  });

  test("without motion spinners keep 10 fps and waiting counts at 1", () => {
    expect(frameRate({ ...none, running: true, motion: false })).toBe(10);
    expect(frameRate({ ...none, waitingOnYou: true, motion: false })).toBe(1);
  });

  test("counting ticks at 1 fps and nothing to do does not tick", () => {
    expect(frameRate({ ...none, counting: true, motion: true })).toBe(1);
    expect(frameRate({ ...none, motion: true })).toBeUndefined();
    expect(frameRate({ ...none, motion: false })).toBeUndefined();
  });
});

describe("pulse", () => {
  test("is the colour itself without motion", () => {
    expect(pulse(dark, dark.warn, 5, false)).toBe(dark.warn);
  });

  test("breathes over 18 frames", () => {
    const values = Array.from({ length: 18 }, (_, f) => pulse(dark, dark.warn, f, true));
    expect(new Set(values).size).toBeGreaterThanOrEqual(2);
    for (let f = 0; f < 18; f++)
      expect(pulse(dark, dark.warn, f + 18, true)).toBe(values[f] as string);
  });

  test("is full colour at its peak and never vanishes into the background", () => {
    const values = Array.from({ length: 18 }, (_, f) => pulse(dark, dark.warn, f, true));
    // the sine peaks between frames 4 and 5, so the brightest frame is within rounding of `warn`
    const channels = (hex: string) =>
      [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
    const peak = channels(values[4] as string);
    channels(dark.warn).forEach((c, i) => {
      expect(Math.abs(c - (peak[i] as number))).toBeLessThanOrEqual(2);
    });
    expect(values).not.toContain(dark.bg);
  });

  test("stays on the 256 palette", () => {
    for (let f = 0; f < 18; f++) {
      const c = pulse(dark256, dark256.warn, f, true);
      expect(nearest256(c)).toBe(c);
    }
  });
});

describe("shimmer", () => {
  const text = "thinking about it";

  test("is one run in the base colour without motion", () => {
    expect(shimmer(dark, text, 3, dark.muted, dark.fg, false)).toEqual([{ text, fg: dark.muted }]);
  });

  test("keeps the text whole and lights some cells", () => {
    let lit = false;
    for (let f = 0; f < 30; f++) {
      const cells = shimmer(dark, text, f, dark.muted, dark.fg, true);
      expect(cells.map((c) => c.text).join("")).toBe(text);
      if (cells.some((c) => c.fg !== dark.muted)) lit = true;
    }
    expect(lit).toBe(true);
  });

  test("is one base run while the highlight is off the text", () => {
    // frame 0: p = -3, three cells left of the first
    expect(shimmer(dark, text, 0, dark.muted, dark.fg, true)).toEqual([{ text, fg: dark.muted }]);
  });

  test("the centre cell is the highlight colour", () => {
    // frame 10: p = 7 - 3 = 4, an integer cell
    const cells = shimmer(dark, text, 10, dark.muted, dark.fg, true);
    expect(cells[4]?.fg).toBe(dark.fg);
  });

  test("stays on the 256 palette", () => {
    for (let f = 0; f < 30; f++)
      for (const c of shimmer(dark256, text, f, dark256.muted, dark256.fg, true))
        expect(nearest256(c.fg)).toBe(c.fg);
  });
});

describe("lane", () => {
  test("a window of three lit cells bouncing along the track", () => {
    for (let f = 0; f < 60; f++) {
      const cells = lane(f, 10, false, true);
      expect(cells).toHaveLength(10);
      expect(cells.filter((c) => c === "lit")).toHaveLength(3);
      expect(cells.filter((c) => c === "track")).toHaveLength(7);
    }
  });

  test("done fills the lane", () => {
    expect(lane(4, 10, true, true)).toEqual(Array(10).fill("done"));
  });

  test("without motion the window is fixed at cells 2..4", () => {
    const expected = lane(0, 10, false, false);
    expect(expected.map((c, i) => (c === "lit" ? i : -1)).filter((i) => i >= 0)).toEqual([2, 3, 4]);
    expect(lane(40, 10, false, false)).toEqual(expected);
  });
});

describe("ease", () => {
  test("eases out and clamps", () => {
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBe(0.75);
    expect(ease(-1)).toBe(0);
    expect(ease(2)).toBe(1);
  });
});

describe("arrivalBand", () => {
  test("sel on the first frame, raised for two more, then nothing", () => {
    expect(arrivalBand(0)).toBe("sel");
    expect(arrivalBand(1)).toBe("raised");
    expect(arrivalBand(2)).toBe("raised");
    expect(arrivalBand(3)).toBeUndefined();
  });
});

describe("revealed", () => {
  test("shows 14 cells a frame from the first, never more than the text", () => {
    expect(revealed(100, 0)).toBe(14);
    expect(revealed(100, 1)).toBe(28);
    expect(revealed(10, 5)).toBe(10);
  });

  test("a long text is whole by the 12th frame", () => {
    expect(revealed(5000, 0)).toBe(417);
    expect(revealed(5000, 11)).toBe(5000);
  });
});

describe("noteArrivals", () => {
  test("keys present at first sight are old; later ones arrive at their frame", () => {
    const first = noteArrivals(undefined, ["a", "b"], 3, true, "s");
    expect(first.at.size).toBe(0);
    const next = noteArrivals(first, ["a", "b", "c"], 7, true, "s");
    expect([...next.at]).toEqual([["c", 7]]);
    expect([...noteArrivals(next, ["a", "b", "c", "d"], 9, true, "s").at]).toEqual([
      ["c", 7],
      ["d", 9],
    ]);
  });

  test("arrivals 12 frames old are pruned, the key stays seen", () => {
    const first = noteArrivals(undefined, ["a"], 0, false, "s");
    const next = noteArrivals(first, ["a", "b"], 2, true, "s");
    expect(next.at.has("b")).toBe(true);
    const later = noteArrivals(next, ["a", "b"], 14, true, "s");
    expect(later.at.size).toBe(0);
    expect(later.seen.has("b")).toBe(true);
  });

  test("keys that appear while not live are taken as old", () => {
    const first = noteArrivals(undefined, ["a"], 0, true, "s");
    const hidden = noteArrivals(first, ["a", "b"], 5, false, "s");
    expect(hidden.at.size).toBe(0);
    expect(noteArrivals(hidden, ["a", "b"], 6, true, "s").at.size).toBe(0);
  });

  test("keys before the session is ready, or landing with it, are old", () => {
    const first = noteArrivals(undefined, ["n"], 0, true, "");
    const starting = noteArrivals(first, ["n", "a"], 1, true, "");
    expect(starting.at.size).toBe(0);
    const ready = noteArrivals(starting, ["n", "a", "b", "c"], 2, true, "s");
    expect(ready.at.size).toBe(0);
    expect([...noteArrivals(ready, ["n", "a", "b", "c", "d"], 3, true, "s").at]).toEqual([
      ["d", 3],
    ]);
  });

  test("nothing new and nothing over gives back the same object", () => {
    const first = noteArrivals(undefined, ["a"], 0, true, "s");
    expect(noteArrivals(first, ["a"], 1, true, "s")).toBe(first);
    const next = noteArrivals(first, ["a", "b"], 2, true, "s");
    expect(noteArrivals(next, ["a", "b"], 5, true, "s")).toBe(next);
    expect(noteArrivals(next, ["a", "b"], 14, true, "s")).not.toBe(next);
  });
});

describe("fadeRuns", () => {
  test("splits into three near-equal runs, left to right", () => {
    expect(fadeRuns("abcdefg", ["a", "b", "c"])).toEqual([
      { text: "abc", fg: "a" },
      { text: "de", fg: "b" },
      { text: "fg", fg: "c" },
    ]);
  });

  test("drops empty runs", () => {
    expect(fadeRuns("ab", ["a", "b", "c"])).toEqual([
      { text: "a", fg: "a" },
      { text: "b", fg: "b" },
    ]);
    expect(fadeRuns("", ["a", "b", "c"])).toEqual([]);
  });
});

describe("countUp", () => {
  test("half a second of frames, from the old value to the new, eased", () => {
    expect(COUNT_FRAMES).toBe(6);
    expect(countUp(0, 6, 0)).toBe(0);
    const mid = countUp(0, 6, 3);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(6);
    expect(countUp(0, 6, 6)).toBe(6);
    expect(countUp(0, 6, 60)).toBe(6);
  });
});
