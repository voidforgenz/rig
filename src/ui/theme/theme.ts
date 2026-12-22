/**
 * Theme tokens: the "Bloom" palette (plum-black ground, pink you, green
 * claude, yellow tool). Light or dark follows the terminal
 * (OpenTUI theme mode; dark when unknown). Without advertised truecolor every token snaps to an
 * xterm-256 entry, with hand-picked fallbacks for the status colours.
 */
import type { ColorDepth, ThemeMode } from "../../persist/config.ts";

export type Multiplexer = "tmux" | "zellij" | "none";

export interface Theme {
  mode: ThemeMode;
  depth: ColorDepth;
  fg: string;
  muted: string;
  subtle: string;
  bg: string;
  /** The frame around the thread: header, HUD, ticker, panel and the strip behind the input. */
  sunken: string;
  raised: string;
  border: string;
  accent: string;
  ok: string;
  warn: string;
  danger: string;
  /** Blue for what was left out on purpose: a todo stage with nothing to do. */
  info: string;
  /** Between warn and danger: a limit pace 10 to 20 points over the elapsed share of its window. */
  orange: string;
  sel: string;
  /** Role colours: you (accent), Claude (ok) and tools (warn). */
  you: string;
  claude: string;
  tool: string;
  /** The you, tool, claude gradient stops. */
  fade: readonly [string, string, string];
  /** Title-band tints for sections and windows that need attention. */
  warnBand: string;
  dangerBand: string;
  accentBand: string;
  /** The fresh-start window's calm green band. */
  okBand: string;
  /** The clickable row under the mouse pointer: a neutral tint, unlike the plum selection. */
  hover: string;
  /** Chat bubbles: title band, body and outline for your messages and for Claude's prose. */
  youBand: string;
  youBody: string;
  youEdge: string;
  claudeBand: string;
  claudeBody: string;
  claudeEdge: string;
}

/** A tree-sitter capture's look; names match by their base, so `keyword` covers `keyword.return`. */
export type CodeStyle = { fg: string; bold?: boolean; italic?: boolean };

/**
 * Code in the thread, diffs and windows in Bloom colours. Variables stay
 * unstyled so they keep the text colour.
 */
export function codeStyles(t: Theme): Record<string, CodeStyle> {
  const yellow = { fg: t.warn };
  const strong = { fg: t.fg, bold: true };
  return {
    keyword: { fg: t.accent, bold: true },
    tag: { fg: t.accent },
    string: { fg: t.ok },
    number: yellow,
    constant: yellow,
    boolean: yellow,
    attribute: yellow,
    type: strong,
    constructor: strong,
    function: strong,
    comment: { fg: t.muted, italic: true },
    punctuation: { fg: t.subtle },
    operator: { fg: t.subtle },
  };
}

type Derived =
  | "you"
  | "claude"
  | "tool"
  | "fade"
  | "warnBand"
  | "dangerBand"
  | "accentBand"
  | "okBand"
  | "hover"
  | (typeof BUBBLES)[number][0];
type Palette = Omit<Theme, "mode" | "depth" | Derived>;
type Fallback = Pick<Palette, "accent" | "ok" | "warn" | "danger" | "info" | "orange" | "sel">;

const PALETTES: Record<ThemeMode, { truecolor: Palette; fallback: Fallback }> = {
  light: {
    truecolor: {
      fg: "#241c26",
      muted: "#6f6472",
      subtle: "#a79da9",
      bg: "#fbf8fa",
      sunken: "#f3eef2",
      raised: "#f1ecf0",
      border: "#ddd3db",
      accent: "#c8246b",
      ok: "#178a4a",
      warn: "#8f6a00",
      danger: "#c63a1f",
      info: "#2563a8",
      orange: "#b35c00",
      sel: "#f6dce8",
    },
    fallback: {
      accent: "#d7005f",
      ok: "#008700",
      warn: "#875f00",
      danger: "#d70000",
      info: "#005faf",
      orange: "#af5f00",
      sel: "#ffd7ff",
    },
  },
  dark: {
    truecolor: {
      fg: "#f6f1f4",
      muted: "#a99fab",
      subtle: "#6e6472",
      bg: "#17141a",
      sunken: "#110e13",
      raised: "#231e27",
      border: "#3b3340",
      accent: "#ff5fa2",
      ok: "#5bea8c",
      warn: "#ffd93d",
      danger: "#ff6a4d",
      info: "#6fb7ff",
      orange: "#ff9f43",
      sel: "#3a2433",
    },
    fallback: {
      accent: "#ff5faf",
      ok: "#5fd787",
      warn: "#ffd75f",
      danger: "#ff5f5f",
      info: "#5fafff",
      orange: "#ffaf5f",
      sel: "#3a3a3a",
    },
  },
};

/** Band tint strength: 16% of the tone over the background. */
const BAND_MIX = 0.16;
/** Strong enough to stay distinct from `raised` after the 256 snap. */
const HOVER_MIX = 0.12;

/** Each bubble shade: the colour it is mixed from, and how much of it goes into `bg`. */
const BUBBLES = [
  ["youBand", "accent", 0.22],
  ["youBody", "accent", 0.08],
  ["youEdge", "accent", 0.6],
  ["claudeBand", "ok", 0.18],
  ["claudeBody", "ok", 0.05],
  ["claudeEdge", "ok", 0.5],
] as const;

export function createTheme(mode: ThemeMode, depth: ColorDepth): Theme {
  const { truecolor, fallback } = PALETTES[mode];
  const warnBand = mix(truecolor.warn, truecolor.bg, BAND_MIX);
  const dangerBand = mix(truecolor.danger, truecolor.bg, BAND_MIX);
  const accentBand = mix(truecolor.accent, truecolor.bg, BAND_MIX);
  const okBand = mix(truecolor.ok, truecolor.bg, BAND_MIX);
  const hover = mix(truecolor.fg, truecolor.bg, HOVER_MIX);
  const bubbles = Object.fromEntries(
    BUBBLES.map(([name, from, amount]) => [name, mix(truecolor[from], truecolor.bg, amount)]),
  ) as Record<(typeof BUBBLES)[number][0], string>;
  const roles = (p: Palette) => ({
    you: p.accent,
    claude: p.ok,
    tool: p.warn,
    fade: [p.accent, p.warn, p.ok] as const,
  });
  if (depth === "truecolor")
    return {
      mode,
      depth,
      ...truecolor,
      ...roles(truecolor),
      warnBand,
      dangerBand,
      accentBand,
      okBand,
      hover,
      ...bubbles,
    };

  const snapped = Object.fromEntries(
    Object.entries(truecolor).map(([token, hex]) => [token, nearest256(hex)]),
  ) as unknown as Palette;
  return {
    mode,
    depth,
    ...snapped,
    ...fallback,
    ...roles({ ...snapped, ...fallback }),
    warnBand: nearest256(warnBand),
    dangerBand: nearest256(dangerBand),
    accentBand: nearest256(accentBand),
    okBand: nearest256(okBand),
    hover: nearest256(hover),
    ...(Object.fromEntries(
      Object.entries(bubbles).map(([name, hex]) => [name, nearest256(hex)]),
    ) as typeof bubbles),
  };
}

/** `configured` is config.toml's theme.color; RIG_COLOR still wins over it. */
export function detectTerminal(
  env: Record<string, string | undefined>,
  configured: "auto" | ColorDepth = "auto",
): {
  depth: ColorDepth;
  multiplexer: Multiplexer;
} {
  const override =
    env.RIG_COLOR === "256" || env.RIG_COLOR === "truecolor" ? env.RIG_COLOR : configured;
  // Windows Terminal sets WT_SESSION but not COLORTERM.
  const advertised =
    env.COLORTERM === "truecolor" || env.COLORTERM === "24bit" || Boolean(env.WT_SESSION);
  const depth: ColorDepth =
    override === "256" || override === "truecolor" ? override : advertised ? "truecolor" : "256";
  const multiplexer: Multiplexer = env.TMUX ? "tmux" : env.ZELLIJ ? "zellij" : "none";
  return { depth, multiplexer };
}

const CUBE = [0, 95, 135, 175, 215, 255];
/** xterm-256 entries 16-255: the 6x6x6 cube, then the 24-step grey ramp. */
const XTERM_256: Array<[number, number, number]> = [
  ...CUBE.flatMap((r) => CUBE.flatMap((g) => CUBE.map((b): [number, number, number] => [r, g, b]))),
  ...Array.from({ length: 24 }, (_, i): [number, number, number] => {
    const v = 8 + i * 10;
    return [v, v, v];
  }),
];

/** `hex`, snapped to the xterm-256 palette when that is all the terminal has. */
export function tone(t: Theme, hex: string): string {
  return t.depth === "256" ? nearest256(hex) : hex;
}

export function nearest256(hex: string): string {
  const [r, g, b] = rgb(hex);
  let best = XTERM_256[0] as [number, number, number];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const entry of XTERM_256) {
    const distance = (entry[0] - r) ** 2 + (entry[1] - g) ** 2 + (entry[2] - b) ** 2;
    if (distance < bestDistance) {
      best = entry;
      bestDistance = distance;
    }
  }
  return toHex(best);
}

export function mix(color: string, base: string, amount: number): string {
  const [ar, ag, ab] = rgb(color);
  const [br, bg, bb] = rgb(base);
  const blend = (x: number, y: number) => Math.round(x * amount + y * (1 - amount));
  return toHex([blend(ar, br), blend(ag, bg), blend(ab, bb)]);
}

function rgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}
