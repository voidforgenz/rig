/**
 * The one sanitiser. Agent and tool text can carry terminal escape sequences; OpenTUI
 * drops ESC but renders the rest as junk. SGR colours become styled spans for the theme
 * to map; every other CSI / OSC / DCS / SOS / PM / APC sequence and C0/C1 control is removed.
 */

export type Color =
  | { kind: "ansi"; index: number }
  | { kind: "256"; index: number }
  | { kind: "rgb"; r: number; g: number; b: number };

export interface Style {
  fg?: Color;
  bg?: Color;
  bold?: true;
  dim?: true;
  italic?: true;
  underline?: true;
  inverse?: true;
  strikethrough?: true;
}

export interface Span {
  text: string;
  style: Style;
}

const ESC = 0x1b;
const BEL = 0x07;
const C1_ST = 0x9c;

export function sanitize(input: string): Span[] {
  const spans: Span[] = [];
  let style: Style = {};
  let text = "";

  const flush = () => {
    if (text === "") return;
    const last = spans[spans.length - 1];
    if (last && sameStyle(last.style, style)) last.text += text;
    else spans.push({ text, style });
    text = "";
  };

  let i = 0;
  const n = input.length;
  while (i < n) {
    const c = input.charCodeAt(i);

    if (
      c === ESC ||
      c === 0x9b ||
      c === 0x9d ||
      c === 0x90 ||
      c === 0x98 ||
      c === 0x9e ||
      c === 0x9f
    ) {
      // Normalise 7-bit `ESC x` and 8-bit C1 introducers to one kind.
      let kind: number;
      let start: number;
      if (c === ESC) {
        if (i + 1 >= n) break;
        kind = input.charCodeAt(i + 1);
        start = i + 2;
      } else {
        kind = { 155: 0x5b, 157: 0x5d, 144: 0x50, 152: 0x58, 158: 0x5e, 159: 0x5f }[c] ?? 0;
        start = i + 1;
      }

      if (kind === 0x5b /* [ CSI */) {
        let j = start;
        while (j < n && input.charCodeAt(j) >= 0x20 && input.charCodeAt(j) <= 0x3f) j++;
        if (j >= n) break; // unterminated: drop the rest
        const final = input.charCodeAt(j);
        if (final >= 0x40 && final <= 0x7e && final === 0x6d /* m */) {
          const params = input.slice(start, j);
          if (!/^[<=>?]/.test(params) && !/[ -/]/.test(params)) {
            flush();
            style = applySgr(style, params);
          }
        }
        i = j + 1;
        continue;
      }

      if (
        kind === 0x5d /* ] OSC */ ||
        kind === 0x50 /* P DCS */ ||
        kind === 0x58 /* X SOS */ ||
        kind === 0x5e /* ^ PM */ ||
        kind === 0x5f /* _ APC */
      ) {
        i = skipString(input, start, kind === 0x5d);
        continue;
      }

      // Other ESC sequences: intermediates (0x20-0x2f) then one final byte.
      let j = start - 1;
      while (j < n && input.charCodeAt(j) >= 0x20 && input.charCodeAt(j) <= 0x2f) j++;
      i = j + 1;
      continue;
    }

    if (c === 0x0d /* CR */) {
      if (input.charCodeAt(i + 1) === 0x0a) text += "\n";
      i += input.charCodeAt(i + 1) === 0x0a ? 2 : 1;
      continue;
    }

    const isControl =
      (c < 0x20 && c !== 0x0a && c !== 0x09) || c === 0x7f || (c >= 0x80 && c <= 0x9f);
    if (!isControl) text += input[i];
    i++;
  }

  flush();
  return spans;
}

export function toPlainText(spans: readonly Span[]): string {
  return spans.map((s) => s.text).join("");
}

/**
 * Inline markdown removed, words kept: `code`, **bold**, __bold__, *em*, _em_ and [label](url).
 * Code spans are taken first and left alone; an unmatched backtick, a lone `*` and intraword
 * underscores stay.
 */
export function plainInline(text: string): string {
  return text
    .split(/(`[^`\n]+`)/)
    .map((part, i) =>
      i % 2 === 1
        ? part.slice(1, -1)
        : part
            .replace(/\[([^\]\n]+)\]\([^)\s]*\)/g, "$1")
            .replace(/\*\*(?=\S)([^*\n]*?\S)\*\*/g, "$1")
            .replace(/(?<![\w_])__(?=\S)(.*?\S)__(?![\w_])/g, "$1")
            .replace(/\*(?=[^\s*])([^*\n]*?[^\s*])\*/g, "$1")
            .replace(/(?<![\w_])_(?=[^\s_])([^_\n]*?[^\s_])_(?![\w_])/g, "$1"),
    )
    .join("");
}

/** Index just past the string terminator (ST, or BEL for OSC); end of input if unterminated. */
function skipString(input: string, from: number, belEnds: boolean): number {
  for (let j = from; j < input.length; j++) {
    const c = input.charCodeAt(j);
    if (c === C1_ST || (belEnds && c === BEL)) return j + 1;
    if (c === ESC && input.charCodeAt(j + 1) === 0x5c /* \ */) return j + 2;
  }
  return input.length;
}

function applySgr(current: Style, params: string): Style {
  const style: Style = { ...current };
  const parts = params === "" ? ["0"] : params.split(";");

  for (let k = 0; k < parts.length; k++) {
    const part = parts[k] ?? "";

    if (part.includes(":")) {
      // Colon sub-parameter form: 38:5:n, 38:2::r:g:b (colour-space slot may be empty).
      const sub = part.split(":");
      const code = Number(sub[0]);
      if (code === 38 || code === 48) {
        const color = extendedColor(sub.slice(1), true);
        if (color) setColor(style, code === 38 ? "fg" : "bg", color);
      }
      continue;
    }

    const code = part === "" ? 0 : Number(part);
    if (code === 38 || code === 48) {
      const mode = Number(parts[k + 1]);
      const take = mode === 5 ? 2 : mode === 2 ? 4 : 1;
      const color = extendedColor(parts.slice(k + 1, k + 1 + take), false);
      if (color) setColor(style, code === 38 ? "fg" : "bg", color);
      k += take;
      continue;
    }

    if (code === 0) {
      for (const key of Object.keys(style) as Array<keyof Style>) delete style[key];
    } else if (code === 1) style.bold = true;
    else if (code === 2) style.dim = true;
    else if (code === 3) style.italic = true;
    else if (code === 4) style.underline = true;
    else if (code === 7) style.inverse = true;
    else if (code === 9) style.strikethrough = true;
    else if (code === 22) {
      delete style.bold;
      delete style.dim;
    } else if (code === 23) delete style.italic;
    else if (code === 24) delete style.underline;
    else if (code === 27) delete style.inverse;
    else if (code === 29) delete style.strikethrough;
    else if (code >= 30 && code <= 37) style.fg = { kind: "ansi", index: code - 30 };
    else if (code === 39) delete style.fg;
    else if (code >= 40 && code <= 47) style.bg = { kind: "ansi", index: code - 40 };
    else if (code === 49) delete style.bg;
    else if (code >= 90 && code <= 97) style.fg = { kind: "ansi", index: code - 90 + 8 };
    else if (code >= 100 && code <= 107) style.bg = { kind: "ansi", index: code - 100 + 8 };
  }
  return style;
}

/** `args` starts at the mode (5 or 2). Colon form 38:2 carries an optional colour-space slot. */
function extendedColor(args: string[], colonForm: boolean): Color | undefined {
  const mode = Number(args[0]);
  if (mode === 5) {
    const index = Number(args[1]);
    return args[1] !== undefined && args[1] !== "" && isByte(index)
      ? { kind: "256", index }
      : undefined;
  }
  if (mode === 2) {
    const rgb = colonForm && args.length >= 5 ? args.slice(2, 5) : args.slice(1, 4);
    if (rgb.length !== 3 || rgb.some((v) => v === "")) return undefined;
    const [r, g, b] = rgb.map(Number) as [number, number, number];
    return isByte(r) && isByte(g) && isByte(b) ? { kind: "rgb", r, g, b } : undefined;
  }
  return undefined;
}

function isByte(v: number): boolean {
  return Number.isInteger(v) && v >= 0 && v <= 255;
}

function setColor(style: Style, key: "fg" | "bg", color: Color): void {
  style[key] = color;
}

function sameStyle(a: Style, b: Style): boolean {
  const keys = Object.keys(a) as Array<keyof Style>;
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]));
}
