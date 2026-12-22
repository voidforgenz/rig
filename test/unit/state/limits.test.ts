import { describe, expect, test } from "bun:test";
import type { RateLimitEvent } from "../../../src/state/events";
import {
  initialLimits,
  limitTone,
  paceShare,
  paceTone,
  reduceLimits,
  resetAt,
  resetLabel,
  resetWhen,
  shownLimits,
  timeLeft,
  WINDOW_MS,
} from "../../../src/state/limits";
import type { Limits } from "../../../src/state/usage.ts";

const HOUR = 3_600_000;
const usage: Limits = {
  fiveHour: { percent: 20, resets: "2pm" },
  week: { percent: 40, resets: "Fri" },
  models: [{ name: "Sonnet", percent: 10 }],
  available: true,
};
const rate = (over: Partial<RateLimitEvent>): RateLimitEvent => ({
  type: "rate_limit",
  sessionId: "s1",
  window: "five_hour",
  status: "allowed",
  ...over,
});
const NOW = new Date(2026, 10, 13, 12, 0, 0).getTime();

describe("limits state", () => {
  test("usage_limits sets limits and checkedAt", () => {
    const s = reduceLimits(initialLimits(), { type: "usage_limits", limits: usage, at: 100 });
    expect(s.limits).toEqual(usage);
    expect(s.checkedAt).toBe(100);
    expect(shownLimits(s, NOW)).toEqual(usage);
  });

  test("a newer live five_hour overrides fiveHour; models stay from /usage", () => {
    let s = reduceLimits(initialLimits(), { type: "usage_limits", limits: usage, at: 100 });
    s = reduceLimits(s, rate({ percent: 55, resetsAt: NOW + 3 * HOUR }), 200);
    const shown = shownLimits(s, NOW);
    expect(shown?.fiveHour).toEqual({ percent: 55, resets: "3pm", resetsAt: NOW + 3 * HOUR });
    expect(shown?.week).toEqual(usage.week);
    expect(shown?.models).toEqual(usage.models);
  });

  test("a live seven_day overrides week", () => {
    let s = reduceLimits(initialLimits(), { type: "usage_limits", limits: usage, at: 100 });
    s = reduceLimits(
      s,
      rate({ window: "seven_day", percent: 70, resetsAt: NOW + 3 * 24 * HOUR }),
      200,
    );
    expect(shownLimits(s, NOW)?.week?.percent).toBe(70);
  });

  test("a live window older than checkedAt does not override", () => {
    let s = reduceLimits(initialLimits(), rate({ percent: 55 }), 50);
    s = reduceLimits(s, { type: "usage_limits", limits: usage, at: 100 });
    expect(shownLimits(s, NOW)?.fiveHour).toEqual(usage.fiveHour);
  });

  test("other windows and updates without percent are ignored", () => {
    let s = reduceLimits(initialLimits(), rate({ window: "other", percent: 90 }), 200);
    s = reduceLimits(s, rate({ percent: undefined }), 200);
    expect(s.live).toEqual({});
  });

  test("live data alone shows before any /usage", () => {
    const s = reduceLimits(initialLimits(), rate({ percent: 30 }), 200);
    expect(shownLimits(s, NOW)).toEqual({ fiveHour: { percent: 30 }, models: [], available: true });
    expect(shownLimits(initialLimits(), NOW)).toBeUndefined();
  });
});

describe("resetLabel", () => {
  test("under 24 h: 12-hour time, minutes only when non-zero", () => {
    expect(resetLabel(NOW + 3 * HOUR, NOW)).toBe("3pm");
    expect(resetLabel(NOW + 3.5 * HOUR, NOW)).toBe("3:30pm");
    expect(resetLabel(new Date(2026, 10, 14, 0, 0).getTime(), NOW)).toBe("12am");
    expect(resetLabel(NOW + 30 * 60_000, NOW)).toBe("12:30pm");
  });

  test("24 h or more: weekday", () => {
    expect(resetLabel(new Date(2026, 10, 16, 12, 0).getTime(), NOW)).toBe("Mon");
  });

  test("past: now", () => {
    expect(resetLabel(NOW - HOUR, NOW)).toBe("now");
  });
});

describe("resetAt", () => {
  // 2026-11-13 12:00 UTC.
  const now = Date.UTC(2026, 10, 13, 12, 0);
  test("a dated /usage reset becomes epoch ms", () => {
    // Nov 17 4:00 AM GMT+9 is Nov 16 19:00 UTC.
    expect(resetAt("Nov 17 at 4:00 AM GMT+9", now)).toBe(Date.UTC(2026, 10, 16, 19, 0));
  });
  test("a time-only reset is the next such wall-clock time", () => {
    // 3:00 PM GMT+9 is 06:00 UTC, already past today.
    expect(resetAt("3:00 PM GMT+9", now)).toBe(Date.UTC(2026, 10, 14, 6, 0));
    // 11:00 PM GMT+0 is 23:00 UTC today.
    expect(resetAt("11 PM GMT+0", now)).toBe(Date.UTC(2026, 10, 13, 23, 0));
    // 9:00 AM GMT+0 already passed today, so tomorrow.
    expect(resetAt("9:00 AM GMT+0", now)).toBe(Date.UTC(2026, 10, 14, 9, 0));
  });
  test("a date earlier in the year rolls to next year", () => {
    expect(resetAt("Jan 2 at 1:00 AM GMT+0", now)).toBe(Date.UTC(2027, 0, 2, 1, 0));
  });
  test("unparseable text and unknown months are undefined", () => {
    expect(resetAt("3pm", now)).toBeUndefined();
    expect(resetAt("Mon", now)).toBeUndefined();
    expect(resetAt("Foo 17 at 4:00 AM GMT+9", now)).toBeUndefined();
    expect(resetAt("", now)).toBeUndefined();
  });
});

describe("paceShare", () => {
  const reset = 1_000_000_000;
  const win = WINDOW_MS.fiveHour;
  test("0 at the window start, 0.5 midway, 1 at the reset", () => {
    expect(paceShare(reset, win, reset - win)).toBe(0);
    expect(paceShare(reset, win, reset - win / 2)).toBe(0.5);
    expect(paceShare(reset, win, reset)).toBe(1);
  });
  test("clamped: reset already past is 1, window not yet started is 0", () => {
    expect(paceShare(reset, win, reset + 5 * HOUR)).toBe(1);
    expect(paceShare(reset, win, reset - win - HOUR)).toBe(0);
  });
  test("window lengths", () => {
    expect(WINDOW_MS).toEqual({ fiveHour: 18_000_000, week: 604_800_000 });
  });
});

describe("limitTone", () => {
  test("claude under 50, tool from 50, danger from 80", () => {
    expect(limitTone(49)).toBe("claude");
    expect(limitTone(50)).toBe("tool");
    expect(limitTone(79)).toBe("tool");
    expect(limitTone(80)).toBe("danger");
  });
});

describe("paceTone", () => {
  test("no tick falls back to limitTone", () => {
    for (const p of [0, 49, 50, 79, 80, 100]) expect(paceTone(p, undefined)).toBe(limitTone(p));
  });
  test("at or under the tick is claude", () => {
    expect(paceTone(40, 0.5)).toBe("claude");
    expect(paceTone(50, 0.5)).toBe("claude");
    expect(paceTone(0, 0)).toBe("claude");
  });
  test("up to 10 over is tool, exactly 10 included", () => {
    expect(paceTone(51, 0.5)).toBe("tool");
    expect(paceTone(60, 0.5)).toBe("tool");
  });
  test("over 10 up to 20 is orange, exactly 20 included", () => {
    expect(paceTone(61, 0.5)).toBe("orange");
    expect(paceTone(70, 0.5)).toBe("orange");
  });
  test("over 20 is danger", () => {
    expect(paceTone(71, 0.5)).toBe("danger");
  });
  test("90% used is danger even under the tick", () => {
    expect(paceTone(90, 0.95)).toBe("danger");
    expect(paceTone(89, 0.95)).toBe("claude");
    expect(paceTone(100, 1)).toBe("danger");
  });
});

describe("timeLeft", () => {
  test("largest unit, floored", () => {
    expect(timeLeft(NOW + 5 * 24 * HOUR + 3 * HOUR, NOW)).toBe("5d");
    expect(timeLeft(NOW + 24 * HOUR, NOW)).toBe("1d");
    expect(timeLeft(NOW + 24 * HOUR - 1, NOW)).toBe("23h");
    expect(timeLeft(NOW + 3 * HOUR + 59 * 60_000, NOW)).toBe("3h");
    expect(timeLeft(NOW + 40 * 60_000 + 30_000, NOW)).toBe("40m");
    expect(timeLeft(NOW + 60_000, NOW)).toBe("1m");
  });
  test("past or under a minute is now", () => {
    expect(timeLeft(NOW + 59_999, NOW)).toBe("now");
    expect(timeLeft(NOW, NOW)).toBe("now");
    expect(timeLeft(NOW - HOUR, NOW)).toBe("now");
  });
});

describe("resetsAt on shown windows", () => {
  const parsed: Limits = {
    fiveHour: { percent: 20, resets: "3:00 PM GMT+0" },
    week: { percent: 40, resets: "Nov 17 at 4:00 AM GMT+9" },
    models: [{ name: "Fable", percent: 10, resets: "Nov 17 at 4:00 AM GMT+9" }],
    available: true,
  };
  const now = Date.UTC(2026, 10, 13, 12, 0);
  test("filled from parseable /usage text; the text is kept", () => {
    const s = reduceLimits(initialLimits(), { type: "usage_limits", limits: parsed, at: 100 });
    const shown = shownLimits(s, now);
    expect(shown?.fiveHour).toEqual({
      percent: 20,
      resets: "3:00 PM GMT+0",
      resetsAt: Date.UTC(2026, 10, 13, 15, 0),
    });
    expect(shown?.week?.resetsAt).toBe(Date.UTC(2026, 10, 16, 19, 0));
    expect(shown?.models[0]?.resetsAt).toBe(Date.UTC(2026, 10, 16, 19, 0));
  });
  test("unparseable text leaves it unset", () => {
    const s = reduceLimits(initialLimits(), { type: "usage_limits", limits: usage, at: 100 });
    expect(shownLimits(s, NOW)?.fiveHour?.resetsAt).toBeUndefined();
  });
  test("a live window carries its own resetsAt", () => {
    let s = reduceLimits(initialLimits(), { type: "usage_limits", limits: usage, at: 100 });
    s = reduceLimits(s, rate({ percent: 55, resetsAt: NOW + 3 * HOUR }), 200);
    expect(shownLimits(s, NOW)?.fiveHour).toEqual({
      percent: 55,
      resets: "3pm",
      resetsAt: NOW + 3 * HOUR,
    });
  });
});

describe("resetWhen", () => {
  test("under 24 h: the time, as resetLabel", () => {
    expect(resetWhen(NOW + 3 * HOUR, NOW)).toBe("3pm");
    expect(resetWhen(NOW + 3.5 * HOUR, NOW)).toBe("3:30pm");
  });

  test("24 h or more: weekday and time", () => {
    expect(resetWhen(new Date(2026, 10, 17, 4, 0).getTime(), NOW)).toBe("Tue 4am");
    expect(resetWhen(new Date(2026, 10, 16, 12, 30).getTime(), NOW)).toBe("Mon 12:30pm");
  });

  test("past: now", () => {
    expect(resetWhen(NOW - HOUR, NOW)).toBe("now");
  });
});
