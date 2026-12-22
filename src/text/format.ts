/** Small text helpers for one-cell-per-character chrome. */

export const SPINNER = "⣾⣽⣻⢿⡿⣟⣯⣷";

export function spinnerFrame(tick: number): string {
  return SPINNER[tick % SPINNER.length] ?? "⣾";
}

/** A run of `╱` `width` cells wide; empty for a width of 0 or less. */
export function stripe(width: number): string {
  return "╱".repeat(Math.max(0, width));
}

export function pad(text: string, width: number): string {
  return text.length >= width ? `${text} ` : text + " ".repeat(width - text.length);
}

/** Cuts to `width` cells with a trailing ellipsis. */
export function clip(text: string, width: number): string {
  if (width <= 0) return "";
  const flat = text.replace(/\s+/g, " ");
  if (Bun.stringWidth(flat) <= width) return flat;
  let kept = "";
  for (const ch of flat) {
    if (Bun.stringWidth(kept + ch) > width - 1) break;
    kept += ch;
  }
  return `${kept}…`;
}

export function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${String(s % 60).padStart(2, "0")}s`;
}

/** An elapsed time for the thread's 6-cell time column: `12s`, `9m 05s`, `12m`, `1h05`. */
export function clockSpan(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 600) return elapsed(ms);
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}`;
}

export function bar(percent: number, width = 14): string {
  const filled = Math.max(0, Math.min(width, Math.round((percent / 100) * width)));
  return "▓".repeat(filled) + "░".repeat(width - filled);
}

const BIG: Record<string, string> = {
  "0": "111101101101111",
  "1": "010110010010111",
  "2": "111001111100111",
  "3": "111001111001111",
  "4": "101101111001001",
  "5": "111100111001111",
  "6": "111100111101111",
  "7": "111001001001001",
  "8": "111101111101111",
  "9": "111101111001111",
};

/** Three rows of 3-cell half-block glyphs (`█ ▀ ▄`) for digits, one blank cell between. */
export function bigDigits(text: string): [string, string, string] {
  const row = (r: number) =>
    [...text]
      .map((ch) => {
        const g = BIG[ch] ?? "0".repeat(15);
        let cells = "";
        for (let c = 0; c < 3; c++) {
          const top = g[r * 6 + c] === "1";
          const bottom = r < 2 && g[r * 6 + 3 + c] === "1";
          cells += top && bottom ? "█" : top ? "▀" : bottom ? "▄" : " ";
        }
        return cells;
      })
      .join(" ");
  return [row(0), row(1), row(2)];
}

/** Cells used out of `width`, and the cell index of the `warnAt` percent mark (inside the bar). */
export function contextBar(
  percent: number,
  width: number,
  warnAt: number,
): { used: number; mark: number } {
  const used = Math.max(0, Math.min(width, Math.round((percent / 100) * width)));
  const mark = Math.max(0, Math.min(width - 1, Math.floor((warnAt / 100) * width)));
  return { used, mark };
}

export function tokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}K` : String(n);
}

/** A token count for a band key: `950`, `610K`, `1M`, `1.5M`. */
export function compactTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1e6) return `${Math.round(n / 1000)}K`;
  return `${+(n / 1e6).toFixed(1)}M`;
}

/** A span's length for display: nothing under a second (a restored row has none at all). */
export function durationLabel(ms: number): string | undefined {
  return ms < 1000 ? undefined : elapsed(ms);
}

/** Local wall-clock `HH:MM`, 24 h. */
export function clockLabel(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** A bubble's time: with `Sat 14 Nov ·` first when it opens a day (nothing before it, or another local day). */
export function bubbleTime(at: number, prevAt: number | undefined): string {
  const d = new Date(at);
  if (prevAt !== undefined && new Date(prevAt).toDateString() === d.toDateString()) {
    return clockLabel(at);
  }
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} · ${clockLabel(at)}`;
}

/**
 * Diff ticks: one `▰` per changed line, scaled down proportionally past `max` ticks in all,
 * with each side that changed keeping at least one.
 */
export function diffBar(
  added: number,
  removed: number,
  max = 10,
): { added: string; removed: string } {
  let a = added;
  let r = removed;
  if (added + removed > max) {
    a =
      added === 0
        ? 0
        : removed === 0
          ? max
          : Math.min(max - 1, Math.max(1, Math.round((added * max) / (added + removed))));
    r = removed === 0 ? 0 : max - a;
  }
  return { added: "▰".repeat(a), removed: "▰".repeat(r) };
}

/** Progress through `total` steps: `●` at the cursor, `○` elsewhere, `━━` joins up to it and `──` after (`●━━○──○`). */
export function stepDots(cursor: number, total: number): string {
  let out = "";
  for (let i = 0; i < total; i++) {
    out += i === cursor ? "●" : "○";
    if (i < total - 1) out += i < Math.max(cursor, 1) ? "━━" : "──";
  }
  return out;
}

/** How long ago an ISO time was: `5m ago`, `3h ago`, `2d ago`. */
export function ago(iso: string | undefined, now: number): string | undefined {
  if (!iso) return undefined;
  const ms = now - Date.parse(iso);
  if (!Number.isFinite(ms)) return undefined;
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min}m ago`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}
