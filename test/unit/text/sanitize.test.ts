import { describe, expect, test } from "bun:test";
import { plainInline, type Span, sanitize, toPlainText } from "../../../src/text/sanitize.ts";

const ESC = "\x1b";
const BEL = "\x07";
const ST = `${ESC}\\`;

function plain(input: string): string {
  return toPlainText(sanitize(input));
}

describe("sanitize: stripping", () => {
  const cases: Array<[string, string, string]> = [
    ["plain text passes", "hello world", "hello world"],
    ["newlines and tabs kept", "a\n\tb", "a\n\tb"],
    ["CRLF becomes LF", "a\r\nb", "a\nb"],
    ["lone CR dropped", "50%\r100%", "50%100%"],
    ["OSC 0 title (BEL)", `${ESC}]0;PWNED${BEL}after`, "after"],
    ["OSC 2 title (ST)", `${ESC}]2;PWNED${ST}after`, "after"],
    ["OSC 52 clipboard", `x${ESC}]52;c;aGVsbG8=${BEL}y`, "xy"],
    ["OSC 8 hyperlink keeps label", `${ESC}]8;;https://e.x${ST}link${ESC}]8;;${ST}`, "link"],
    ["unterminated OSC swallows rest", `ok${ESC}]0;never ends`, "ok"],
    ["clear screen", `${ESC}[2Jtext`, "text"],
    ["cursor home + moves", `${ESC}[H${ESC}[10;20H${ESC}[3Aa${ESC}[2Kb`, "ab"],
    ["private mode set (alt screen)", `${ESC}[?1049hz${ESC}[?25l`, "z"],
    ["DCS string", `${ESC}Pq#0;2;0;0;0${ST}after`, "after"],
    ["APC string", `${ESC}_Gf=100;AAAA${ST}after`, "after"],
    ["PM and SOS strings", `${ESC}^pm${ST}${ESC}Xsos${ST}ok`, "ok"],
    ["two-byte ESC (reset, save cursor)", `${ESC}c${ESC}7a${ESC}8`, "a"],
    ["charset designation", `${ESC}(Bx${ESC})0`, "x"],
    ["C1 CSI", "\u009b2Jx", "x"],
    ["C1 OSC with C1 ST", "\u009d0;title\u009cy", "y"],
    ["other C0 controls", "a\x07b\x08c\x00d\x7fe", "abcde"],
    ["trailing lone ESC", `abc${ESC}`, "abc"],
    ["unterminated CSI", `abc${ESC}[12;`, "abc"],
    ["unicode kept", "héllo ✓ 日本", "héllo ✓ 日本"],
  ];
  for (const [name, input, expected] of cases) {
    test(name, () => expect(plain(input)).toBe(expected));
  }
});

describe("sanitize: SGR to spans", () => {
  test("basic colour then reset", () => {
    expect(sanitize(`${ESC}[31mred${ESC}[0m plain`)).toEqual<Span[]>([
      { text: "red", style: { fg: { kind: "ansi", index: 1 } } },
      { text: " plain", style: {} },
    ]);
  });

  test("empty SGR is a reset", () => {
    expect(sanitize(`${ESC}[1mb${ESC}[mn`)).toEqual<Span[]>([
      { text: "b", style: { bold: true } },
      { text: "n", style: {} },
    ]);
  });

  test("nested attributes accumulate and unset individually", () => {
    expect(sanitize(`${ESC}[1m${ESC}[4mbu${ESC}[22mu${ESC}[24mn`)).toEqual<Span[]>([
      { text: "bu", style: { bold: true, underline: true } },
      { text: "u", style: { underline: true } },
      { text: "n", style: {} },
    ]);
  });

  test("combined params, bright, background, defaults", () => {
    expect(sanitize(`${ESC}[1;92;44mx${ESC}[39my${ESC}[49mz`)).toEqual<Span[]>([
      {
        text: "x",
        style: { bold: true, fg: { kind: "ansi", index: 10 }, bg: { kind: "ansi", index: 4 } },
      },
      { text: "y", style: { bold: true, bg: { kind: "ansi", index: 4 } } },
      { text: "z", style: { bold: true } },
    ]);
  });

  test("bright background", () => {
    expect(sanitize(`${ESC}[103mx`)).toEqual<Span[]>([
      { text: "x", style: { bg: { kind: "ansi", index: 11 } } },
    ]);
  });

  test("256-colour and truecolor, semicolon and colon forms", () => {
    expect(
      sanitize(`${ESC}[38;5;208ma${ESC}[48;2;1;2;3mb${ESC}[0;38:2::10:20:30mc${ESC}[38:5:9md`),
    ).toEqual<Span[]>([
      { text: "a", style: { fg: { kind: "256", index: 208 } } },
      {
        text: "b",
        style: { fg: { kind: "256", index: 208 }, bg: { kind: "rgb", r: 1, g: 2, b: 3 } },
      },
      { text: "c", style: { fg: { kind: "rgb", r: 10, g: 20, b: 30 } } },
      { text: "d", style: { fg: { kind: "256", index: 9 } } },
    ]);
  });

  test("dim, italic, inverse, strikethrough and their resets", () => {
    expect(sanitize(`${ESC}[2;3;7;9mx${ESC}[23;27;29my${ESC}[22mz`)).toEqual<Span[]>([
      { text: "x", style: { dim: true, italic: true, inverse: true, strikethrough: true } },
      { text: "y", style: { dim: true } },
      { text: "z", style: {} },
    ]);
  });

  test("malformed extended colour is ignored, not thrown", () => {
    expect(sanitize(`${ESC}[38;5mx${ESC}[38;2;1mz${ESC}[38;7my`)).toEqual<Span[]>([
      { text: "xzy", style: {} },
    ]);
  });

  test("unknown SGR codes ignored; adjacent equal styles merge", () => {
    expect(sanitize(`a${ESC}[5mb${ESC}[2Jc`)).toEqual<Span[]>([{ text: "abc", style: {} }]);
  });

  test("styles survive stripped sequences in between", () => {
    expect(sanitize(`${ESC}[31mr${ESC}]0;t${BEL}r`)).toEqual<Span[]>([
      { text: "rr", style: { fg: { kind: "ansi", index: 1 } } },
    ]);
  });

  test("empty input gives no spans", () => {
    expect(sanitize("")).toEqual([]);
    expect(sanitize(`${ESC}[31m`)).toEqual([]);
  });
});

describe("plainInline", () => {
  test("code loses its backticks; an unmatched backtick stays", () => {
    expect(plainInline("Fix `AGENTS.md` now")).toBe("Fix AGENTS.md now");
    expect(plainInline("a ` b")).toBe("a ` b");
  });

  test("bold and emphasis keep the words", () => {
    expect(plainInline("**bold** and __bold__")).toBe("bold and bold");
    expect(plainInline("*em* and _em_")).toBe("em and em");
  });

  test("intraword underscores and a lone star stay", () => {
    expect(plainInline("see snake_case_name")).toBe("see snake_case_name");
    expect(plainInline("2 * 3")).toBe("2 * 3");
  });

  test("a link keeps its label", () => {
    expect(plainInline("open [the docs](https://x.dev/a_b) now")).toBe("open the docs now");
  });

  test("text inside backticks is not processed", () => {
    expect(plainInline("`a_b_c`")).toBe("a_b_c");
    expect(plainInline("`**x**`")).toBe("**x**");
    expect(plainInline("`[a](b)` and *c*")).toBe("[a](b) and c");
  });
});
