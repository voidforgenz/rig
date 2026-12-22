/** Motion helpers: pure functions of the frame counter, so a frozen frame is a stable snapshot. */
import { mix, type Theme, tone } from "./theme.ts";

export const FRAME_MS = 90;
const SPIN_FPS = 10;
const PULSE_FRAMES = 18;
const LANE_WINDOW = 3;
const LANE_SPEED = 0.6;
const FIXED_LANE_START = 2;

export function frameRate(s: {
  running: boolean;
  waitingOnYou: boolean;
  animating: boolean;
  counting: boolean;
  motion: boolean;
}): number | undefined {
  if (s.motion && (s.running || s.waitingOnYou || s.animating)) return 1000 / FRAME_MS;
  if (s.running) return SPIN_FPS;
  return s.waitingOnYou || s.counting ? 1 : undefined;
}

/** `color` breathing towards the background and back, once every 18 frames. */
export function pulse(t: Theme, color: string, frame: number, motion: boolean): string {
  if (!motion) return color;
  const k = (Math.sin((frame * 2 * Math.PI) / PULSE_FRAMES) + 1) / 2;
  return tone(t, mix(color, t.bg, 1 - 0.6 * (1 - k)));
}

/** A highlight sweeping across `text`: one run per cell while it passes, else one base run. */
export function shimmer(
  t: Theme,
  text: string,
  frame: number,
  base: string,
  hi: string,
  motion: boolean,
): Array<{ text: string; fg: string }> {
  if (!motion) return [{ text, fg: base }];
  const chars = [...text];
  const p = ((frame * 0.7) % (chars.length + 12)) - 3;
  if (p <= -3 || p >= chars.length + 2) return [{ text, fg: base }];
  return chars.map((ch, i) => {
    const d = Math.abs(i - p);
    return { text: ch, fg: d < 3 ? tone(t, mix(hi, base, 1 - d / 3)) : base };
  });
}

/** A dot's glow, from rest up to full and back down, in thirds. */
const GLOW = [0, 1, 2, 3, 2, 1] as const;
/** Frames a dot takes to glow once and rest before the next. */
const GLOW_CYCLE = 12;
/** Frames each dot starts after the one before it. */
const GLOW_LAG = 2;
/** How much of its colour a resting dot keeps. */
const GLOW_REST = 0.3;

/** Three dots lighting up one after another, like a messaging app's typing sign; all lit without motion. */
export function typingDots(
  t: Theme,
  color: string,
  frame: number,
  motion: boolean,
): Array<{ text: string; fg: string }> {
  return [0, 1, 2].map((dot) => {
    const glow = motion ? (GLOW[(frame + GLOW_CYCLE - dot * GLOW_LAG) % GLOW_CYCLE] ?? 0) : 3;
    const fg = tone(t, mix(color, t.bg, GLOW_REST + (1 - GLOW_REST) * (glow / 3)));
    return { text: dot < 2 ? "● " : "●", fg };
  });
}

/** `text` in three near-equal runs, left to right, in `colors` (empty runs dropped). */
export function fadeRuns(
  text: string,
  colors: readonly [string, string, string],
): Array<{ text: string; fg: string }> {
  const chars = [...text];
  const base = Math.floor(chars.length / 3);
  const extra = chars.length % 3;
  let at = 0;
  return colors
    .map((fg, i) => {
      const size = base + (i < extra ? 1 : 0);
      const run = { text: chars.slice(at, at + size).join(""), fg };
      at += size;
      return run;
    })
    .filter((run) => run.text !== "");
}

/** A scanner lane: a window of three lit cells bouncing along the track. */
export function lane(
  frame: number,
  cells: number,
  done: boolean,
  motion: boolean,
): Array<"lit" | "track" | "done"> {
  if (done) return Array.from({ length: cells }, () => "done");
  const span = Math.max(cells - LANE_WINDOW, 0);
  let start = FIXED_LANE_START;
  if (motion && span > 0) {
    const x = (frame * LANE_SPEED) % (2 * span);
    start = Math.round(x <= span ? x : 2 * span - x);
  }
  return Array.from({ length: cells }, (_, i) =>
    i >= start && i < start + LANE_WINDOW ? "lit" : "track",
  );
}

/** Ease-out quad, clamped to 0..1. */
export function ease(p: number): number {
  const c = Math.min(Math.max(p, 0), 1);
  return 1 - (1 - c) ** 2;
}

/** Frames a score takes to count up to its new value: half a second. */
export const COUNT_FRAMES = Math.round(500 / FRAME_MS);
/** Frames a score box stays `warnBand` after its score rises. */
export const FLASH_FRAMES = 6;

/** The number a count-up from `from` to `to` shows `age` frames in, eased; `to` once it is over. */
export function countUp(from: number, to: number, age: number): number {
  if (age >= COUNT_FRAMES) return to;
  return Math.round(from + (to - from) * ease(age / COUNT_FRAMES));
}

const ARRIVAL_FRAMES = 3;
/** Frames a toggled section takes to unfold and its gauges to fill. */
export const UNFOLD_FRAMES = 8;
const REVEAL_CELLS = 14;
/** Frames after which any arrival is over: its band is gone and its prose whole. */
export const REVEAL_FRAMES = 12;

/** A new row's tint by frames since it arrived: `sel` first, `raised` for two more, then none. */
export function arrivalBand(age: number): "sel" | "raised" | undefined {
  if (age < 0 || age >= ARRIVAL_FRAMES) return undefined;
  return age === 0 ? "sel" : "raised";
}

/**
 * How many cells of a `length`-cell text show `age` frames in: 14 a frame from the first, or
 * faster for a long text so it is always whole by the 12th frame.
 */
export function revealed(length: number, age: number): number {
  const frames = Math.max(age, 0) + 1;
  return Math.min(
    length,
    Math.max(frames * REVEAL_CELLS, Math.ceil((length * frames) / REVEAL_FRAMES)),
  );
}

/**
 * The keys a tab's transcript has shown, the frame each later one first appeared at, and the
 * session they were noted under (`""` before it is ready).
 */
export interface Arrivals {
  seen: ReadonlySet<string>;
  at: ReadonlyMap<string, number>;
  session: string;
}

/**
 * Folds the transcript's current `keys` (of `session`, `""` until it is ready) into `prev`. Keys
 * already present at first sight (a restored session, or a tab opened after items landed while it
 * was hidden) are old and never animate, and so are keys that appear before the session is ready
 * or with it becoming ready (a resume's replayed history lands with its `session_ready`). With
 * `live`, keys that appear while the same ready session stays in view get an arrival at `frame`.
 * Arrivals 12 or more frames old are dropped (they are over); `seen` keeps every key. Nothing
 * new, nothing dropped and the same session gives back `prev` itself.
 */
export function noteArrivals(
  prev: Arrivals | undefined,
  keys: readonly string[],
  frame: number,
  live: boolean,
  session: string,
): Arrivals {
  const ready = live && session !== "" && prev?.session === session;
  let seen: Set<string> | undefined;
  let at: Map<string, number> | undefined;
  for (const [key, born] of prev?.at ?? []) {
    if (frame - born < REVEAL_FRAMES) continue;
    at ??= new Map(prev?.at);
    at.delete(key);
  }
  for (const key of keys) {
    if (prev?.seen.has(key) || seen?.has(key)) continue;
    seen ??= new Set(prev?.seen);
    seen.add(key);
    if (ready) {
      at ??= new Map(prev?.at);
      at.set(key, frame);
    }
  }
  if (prev && !seen && !at && prev.session === session) return prev;
  return { seen: seen ?? new Set(prev?.seen), at: at ?? new Map(prev?.at), session };
}
