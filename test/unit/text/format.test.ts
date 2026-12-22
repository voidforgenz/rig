import { describe, expect, test } from "bun:test";
import {
  bigDigits,
  bubbleTime,
  clockLabel,
  compactTokens,
  contextBar,
  diffBar,
  spinnerFrame,
  stripe,
} from "../../../src/text/format.ts";

describe("clockLabel", () => {
  test("is local HH:MM, 24 h", () => {
    expect(clockLabel(new Date(2026, 10, 12, 16, 41).getTime())).toBe("16:41");
    expect(clockLabel(new Date(2026, 10, 12, 4, 5).getTime())).toBe("04:05");
  });
});

describe("bubbleTime", () => {
  const at = new Date(2026, 10, 14, 14, 2).getTime();
  test("the first bubble of a day carries its date", () => {
    expect(bubbleTime(at, undefined)).toBe("Sat 14 Nov · 14:02");
    expect(bubbleTime(at, new Date(2026, 10, 13, 23, 59).getTime())).toBe("Sat 14 Nov · 14:02");
  });
  test("later bubbles that day carry the time only", () => {
    expect(bubbleTime(at, new Date(2026, 10, 14, 0, 1).getTime())).toBe("14:02");
  });
});

describe("diffBar", () => {
  test("one tick per line", () => {
    expect(diffBar(2, 1)).toEqual({ added: "▰▰", removed: "▰" });
    expect(diffBar(3, 0)).toEqual({ added: "▰▰▰", removed: "" });
  });

  test("scales down past the max, keeping each changed side", () => {
    const bar = diffBar(40, 10);
    expect(bar.added.length + bar.removed.length).toBe(10);
    expect(bar.added.length).toBe(8);
    expect(diffBar(100, 1)).toEqual({ added: "▰".repeat(9), removed: "▰" });
    expect(diffBar(1, 100)).toEqual({ added: "▰", removed: "▰".repeat(9) });
  });
});

describe("compactTokens", () => {
  test("whole K under a million, M with one decimal dropped when round", () => {
    expect(compactTokens(950)).toBe("950");
    expect(compactTokens(610_000)).toBe("610K");
    expect(compactTokens(1_000_000)).toBe("1M");
    expect(compactTokens(1_500_000)).toBe("1.5M");
  });
});

describe("bigDigits", () => {
  test("a digit is three rows of half-block cells", () => {
    expect(bigDigits("1")).toEqual(["▄█ ", " █ ", "▀▀▀"]);
  });

  test("6 uses all three cell kinds", () => {
    expect(bigDigits("6")).toEqual(["█▀▀", "█▀█", "▀▀▀"]);
  });

  test("glyphs are 3 cells with a 1 cell gap, and % has no glyph", () => {
    expect(bigDigits("61")[0]).toHaveLength(7);
    expect(bigDigits("%")).toEqual(["   ", "   ", "   "]);
  });
});

describe("contextBar", () => {
  test("used cells and the mark index", () => {
    expect(contextBar(61, 40, 75)).toEqual({ used: 24, mark: 30 });
  });

  test("the mark stays inside the bar", () => {
    expect(contextBar(0, 10, 100).mark).toBe(9);
  });
});

describe("spinnerFrame", () => {
  test("cycles the eight braille frames", () => {
    expect(spinnerFrame(0)).toBe("⣾");
    expect(spinnerFrame(1)).toBe("⣽");
    expect(spinnerFrame(8)).toBe("⣾");
  });
});

describe("stripe", () => {
  test("is ╱ repeated, empty for width 0 or less", () => {
    expect(stripe(3)).toBe("╱╱╱");
    expect(stripe(0)).toBe("");
    expect(stripe(-2)).toBe("");
  });
});
