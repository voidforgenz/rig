import type { RateLimitEvent } from "./events";
import type { Limits, LimitWindow } from "./usage.ts";

const DAY = 86_400_000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const USAGE_RESET =
  /^(?:([A-Za-z]{3,}) (\d{1,2}) at )?(\d{1,2})(?::(\d{2}))? ?([AP]M) GMT([+-]\d{1,2})$/i;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Window lengths in ms: the 5-hour limit, and the weekly limits (all models and each model). */
export const WINDOW_MS = { fiveHour: 18_000_000, week: 604_800_000 };

/** The colour token for a limit reading: claude under 50, tool from 50, danger from 80. */
export function limitTone(percent: number): "claude" | "tool" | "danger" {
  return percent >= 80 ? "danger" : percent >= 50 ? "tool" : "claude";
}

/**
 * A `/usage` reset time as epoch ms. `/usage` words it `Nov 17 at 4:00 AM GMT+9` or `3:00 PM
 * GMT+9`. Anything else, such as a live update's `3pm`, is undefined.
 */
export function resetAt(text: string, now: number): number | undefined {
  const m = USAGE_RESET.exec(text.trim());
  if (!m) return undefined;
  const hour = (Number(m[3]) % 12) + (m[5]?.toUpperCase() === "PM" ? 12 : 0);
  const offset = Number(m[6]) * 3_600_000;
  const minute = Number(m[4] ?? 0);
  // Wall-clock fields in the stated zone, read from a UTC date shifted by the offset.
  const zoned = new Date(now + offset);
  let ms: number;
  if (m[1] !== undefined && m[2] !== undefined) {
    const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
    if (month === -1) return undefined;
    ms = Date.UTC(zoned.getUTCFullYear(), month, Number(m[2]), hour, minute) - offset;
    if (ms < now - 180 * DAY)
      ms = Date.UTC(zoned.getUTCFullYear() + 1, month, Number(m[2]), hour, minute) - offset;
  } else {
    ms =
      Date.UTC(zoned.getUTCFullYear(), zoned.getUTCMonth(), zoned.getUTCDate(), hour, minute) -
      offset;
    if (ms <= now) ms += DAY;
  }
  return ms;
}

/** How much of a window has elapsed, 0..1: the window is the `windowMs` before `resetMs`. */
export function paceShare(resetMs: number, windowMs: number, now: number): number {
  return Math.min(1, Math.max(0, (now - (resetMs - windowMs)) / windowMs));
}

/**
 * The colour token for a limit against its pace tick. With no tick it is `limitTone`. With one,
 * points used over the tick: at or under claude, up to 10 tool, up to 20 orange, beyond danger;
 * 90% used is danger regardless.
 */
export function paceTone(
  percent: number,
  pace: number | undefined,
): "claude" | "tool" | "orange" | "danger" {
  if (pace === undefined) return limitTone(percent);
  const over = percent - pace * 100;
  if (percent >= 90) return "danger";
  if (over <= 0) return "claude";
  if (over <= 10) return "tool";
  if (over <= 20) return "orange";
  return "danger";
}

/** Time until `ms` in its largest whole unit: `5d`, `3h`, `40m`; `now` when past or under a minute. */
export function timeLeft(ms: number, now: number): string {
  const left = ms - now;
  if (left >= DAY) return `${Math.floor(left / DAY)}d`;
  if (left >= 3_600_000) return `${Math.floor(left / 3_600_000)}h`;
  if (left >= 60_000) return `${Math.floor(left / 60_000)}m`;
  return "now";
}

/** A live rate-limit reading for one window; `resetsAt` is epoch ms, `at` when it arrived. */
export interface LiveWindow {
  percent: number;
  resetsAt?: number;
  at: number;
}

/** Account-wide limits: the last `/usage` reply plus live updates from any tab. */
export interface LimitsState {
  limits?: Limits;
  checkedAt?: number;
  live: Partial<Record<"five_hour" | "seven_day", LiveWindow>>;
}

/** The side session's `/usage` result (never goes through a tab's event log, so not a RigEvent). */
export type UsageLimitsInput = { type: "usage_limits"; limits: Limits; at: number };

export function initialLimits(): LimitsState {
  return { live: {} };
}

/** A reset time as a short local label: `3pm` / `3:30pm` under 24 h away, a weekday (`Mon`) beyond, `now` once past. */
export function resetLabel(ms: number, now: number): string {
  if (ms <= now) return "now";
  const date = new Date(ms);
  if (ms - now >= DAY) return WEEKDAYS[date.getDay()] ?? "";
  return clock12(date);
}

/** Like `resetLabel`, with the time after the weekday a day or more away: `Tue 4am`. */
export function resetWhen(ms: number, now: number): string {
  if (ms - now < DAY) return resetLabel(ms, now);
  const date = new Date(ms);
  return `${WEEKDAYS[date.getDay()] ?? ""} ${clock12(date)}`;
}

/** Local 12-hour time, minutes only when non-zero: `3pm`, `3:30pm`. */
function clock12(date: Date): string {
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const suffix = hours >= 12 ? "pm" : "am";
  const hour = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour}${minutes === 0 ? "" : `:${String(minutes).padStart(2, "0")}`}${suffix}`;
}

/** Folds a `/usage` result or a live rate-limit event in; `now` stamps a live event. Other windows and percent-less updates are ignored. */
export function reduceLimits(
  state: LimitsState,
  event: UsageLimitsInput | RateLimitEvent,
  now: number = Date.now(),
): LimitsState {
  if (event.type === "usage_limits") {
    return { ...state, limits: event.limits, checkedAt: event.at };
  }
  if (event.window === "other" || event.percent === undefined) return state;
  const live: LiveWindow = { percent: event.percent, at: now };
  if (event.resetsAt !== undefined) live.resetsAt = event.resetsAt;
  return { ...state, live: { ...state.live, [event.window]: live } };
}

function withReset<W extends LimitWindow>(window: W, now: number): W {
  if (window.resetsAt !== undefined || window.resets === undefined) return window;
  const at = resetAt(window.resets, now);
  return at === undefined ? window : { ...window, resetsAt: at };
}

function overlay(
  base: LimitWindow | undefined,
  live: LiveWindow | undefined,
  state: LimitsState,
  now: number,
): LimitWindow | undefined {
  if (!live || live.at <= (state.checkedAt ?? -Infinity)) return base && withReset(base, now);
  const window: LimitWindow = { percent: live.percent };
  if (live.resetsAt !== undefined) {
    window.resets = resetLabel(live.resetsAt, now);
    window.resetsAt = live.resetsAt;
    return window;
  }
  if (base?.resets !== undefined) window.resets = base.resets;
  return withReset(window, now);
}

/** What to show: `/usage` limits, with any live window newer than the last check overriding its match. Models come from `/usage` only. */
export function shownLimits(state: LimitsState, now: number): Limits | undefined {
  const fiveHour = overlay(state.limits?.fiveHour, state.live.five_hour, state, now);
  const week = overlay(state.limits?.week, state.live.seven_day, state, now);
  if (!state.limits && !fiveHour && !week) return undefined;
  const shown: Limits = {
    models: (state.limits?.models ?? []).map((m) => withReset(m, now)),
    available: state.limits?.available ?? true,
  };
  if (fiveHour) shown.fiveHour = fiveHour;
  if (week) shown.week = week;
  if (fiveHour || week) shown.available = true;
  return shown;
}
