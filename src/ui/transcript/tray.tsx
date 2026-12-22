import { For, Index, type JSX, Show } from "solid-js";
import { firstCommand } from "../../state/your-move.ts";
import { stepDots } from "../../text/format.ts";
import { plainInline, sanitize, toPlainText } from "../../text/sanitize.ts";
import { useDisplay } from "../redact-context.ts";
import { useHover } from "../theme/hover.ts";
import { GUTTER, MARK } from "../theme/spacing.ts";
import { Bold, Chip, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

/** A card's width when `count` cards share `contentCols`, two columns apart. */
const cardCols = (contentCols: number, count: number) => Math.floor((contentCols + 2) / count) - 2;

/** Cells of step text a card line holds: the card less its label gutter and right padding. */
const cardText = (cardWidth: number) => cardWidth - MARK - GUTTER;

/**
 * Cards need room for a few words each; 2 to 4 steps sit side by side from 90 content columns,
 * unless a step (plain text) needs more than a card's two lines, when the list shows each whole.
 */
export function stepLayout(contentCols: number, steps: readonly string[]): "cards" | "list" {
  if (contentCols < 90 || steps.length < 2 || steps.length > 4) return "list";
  const width = cardText(cardCols(contentCols, steps.length));
  return steps.every((step) => wrapFirst(step, width)[1].length <= width) ? "cards" : "list";
}

/** The first line of `text` wrapped at `width` cells (on a space when there is one), and the rest. */
function wrapFirst(text: string, width: number): [string, string] {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= width) return [flat, ""];
  const at = flat.lastIndexOf(" ", width);
  const cut = at > 0 ? at : width;
  return [flat.slice(0, cut), flat.slice(cut).trim()];
}

/**
 * `text` wrapped at `width` cells on spaces, every word kept; a word wider than `width` breaks
 * across rows.
 */
function wrapAll(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (Bun.stringWidth(joined) <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const char of word) {
      if (line && Bun.stringWidth(line + char) > width) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
  }
  if (line) lines.push(line);
  return lines;
}

/** Cells the band's left side takes: the chip (3), a space, and the title. */
const BAND_TITLE = "your move";
const BAND_LEFT = 3 + 1 + BAND_TITLE.length;
/** Band padding: a gutter each side. */
const BAND_PADDING = 2 * GUTTER;

/**
 * The steps Claude left for the user, docked above the input: an accent title band over a
 * raised body, with no outline. The lit step (while focused) copies its first command on enter.
 * `width` is the column the tray sits in. `compact` is the ticker column's form: the band keeps
 * the title and `n/N`, and each step wraps whole in the narrow column, a blank row between.
 */
export function YourMoveTray(props: {
  steps: string[];
  cursor: number;
  focused: boolean;
  width: number;
  compact?: boolean;
  /** Compact only: the rows the tray may take, band included. */
  rows?: number;
  onFocus(): void;
  /** A click on step i (0-based): light it and copy its command. */
  onPick(i: number): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  /** A step as drawn: inline markdown removed, then masked. */
  const shown = (step: string) => show(plainInline(toPlainText(sanitize(step))));
  const count = () => props.steps.length;
  const content = () => props.width - 2 * GUTTER;
  const plain = () => props.steps.map(shown);
  const cards = () => stepLayout(content(), plain()) === "cards";
  const cardWidth = () => cardCols(content(), count());
  const hint = () => (props.focused ? "esc hide" : "tab to focus");
  const position = () => `${props.cursor + 1} of ${count()}`;
  /** Dots, then the hint, drop as the column narrows; the position never does. */
  const right = () => {
    const room = props.width - BAND_LEFT - BAND_PADDING;
    const size = (dots: string, tip: string) =>
      (dots ? dots.length + 3 : 0) + position().length + (tip ? tip.length + 2 : 0);
    const dots = stepDots(props.cursor, count());
    if (size(dots, hint()) <= room) return { dots, hint: hint() };
    if (size("", hint()) <= room) return { dots: "", hint: hint() };
    return { dots: "", hint: "" };
  };

  /** Compact: a step's `N ` label and its wrapped rows. */
  const label = (i: number) => `${i + 1} `;
  const stepLines = (i: number) =>
    wrapAll(plain()[i] ?? "", props.width - 2 * GUTTER - label(i).length);
  /**
   * Compact: the first step drawn. Short of `rows`, the earlier steps give way so the lit step
   * (while focused) stays in view, under a `…` row; unfocused, it is the first step.
   */
  const start = () => {
    const lit = props.cursor;
    if (!props.focused || props.rows === undefined || lit <= 0) return 0;
    const room = props.rows - 1;
    const heights = plain().map((_, i) => stepLines(i).length);
    /** Rows from step `s` through the lit one: their rows, a blank between each, the `…` row. */
    const cost = (s: number) =>
      heights.slice(s, lit + 1).reduce((sum, h) => sum + h, 0) + (lit - s) + (s > 0 ? 1 : 0);
    let s = lit;
    while (s > 0 && cost(s - 1) <= room) s--;
    return s;
  };

  /**
   * The ticker column's form; the band and body take a gutter of padding a side. Short of rows, the
   * band stays: steps before the lit one give way at the top (marked `…`), and those after it clip
   * at the bottom.
   */
  const compactTray = () => (
    <box flexShrink={1} flexDirection="column" overflow="hidden">
      <box
        flexDirection="row"
        flexShrink={0}
        justifyContent="space-between"
        paddingLeft={GUTTER}
        paddingRight={GUTTER}
        backgroundColor={t.accentBand}
        onMouseDown={() => props.onFocus()}
      >
        <text wrapMode="none" truncate>
          <Chip text="›" bg={t.accent} />
          <Span> </Span>
          <Bold fg={t.accent}>{BAND_TITLE}</Bold>
        </text>
        <text wrapMode="none" flexShrink={0} fg={t.muted}>
          {`${props.cursor + 1}/${count()}`}
        </text>
      </box>
      <box
        flexShrink={1}
        overflow="hidden"
        paddingLeft={GUTTER}
        paddingRight={GUTTER}
        backgroundColor={t.raised}
        flexDirection="column"
      >
        <Show when={start() > 0}>
          <text fg={t.subtle} flexShrink={0}>
            …
          </text>
        </Show>
        <For each={plain()}>
          {(_, i) => {
            const lit = () => props.focused && i() === props.cursor;
            const hover = useHover();
            return (
              <Show when={i() >= start()}>
                <box
                  flexDirection="column"
                  flexShrink={0}
                  marginTop={i() > start() ? 1 : 0}
                  backgroundColor={lit() ? t.sel : hover.hovered() ? t.hover : t.raised}
                  onMouseDown={() => props.onPick(i())}
                  {...hover.handlers}
                >
                  <For each={stepLines(i())}>
                    {(line, row) => (
                      <text fg={lit() ? t.fg : t.muted} wrapMode="none" truncate>
                        {row() === 0 ? (
                          <Span fg={lit() ? t.accent : t.subtle}>{label(i())}</Span>
                        ) : (
                          <Span>{" ".repeat(label(i()).length)}</Span>
                        )}
                        <Span>{line}</Span>
                      </text>
                    )}
                  </For>
                </box>
              </Show>
            );
          }}
        </For>
      </box>
    </box>
  );

  const card = (step: () => string, i: () => number) => {
    const hover = useHover();
    const lit = () => i() === props.cursor;
    const bg = () => (lit() && props.focused ? t.sel : hover.hovered() ? t.hover : t.raised);
    const lines = () => wrapFirst(plain()[i()] ?? "", cardText(cardWidth()));
    const copyRow = () =>
      lit() && props.focused && lines()[1] === "" && firstCommand(step()) !== undefined;
    const label = (): JSX.Element =>
      lit() ? <Bold fg={t.accent}>{i() + 1}</Bold> : <Span fg={t.subtle}>{i() + 1}</Span>;
    return (
      <box
        width={cardWidth()}
        flexShrink={0}
        marginRight={i() < count() - 1 ? 2 : 0}
        flexDirection="column"
        backgroundColor={bg()}
        onMouseDown={() => props.onPick(i())}
        {...hover.handlers}
      >
        <text fg={lit() ? t.fg : t.muted} wrapMode="none" truncate>
          {label()}
          <Span>{` ${lines()[0]}`}</Span>
        </text>
        <text fg={t.muted} wrapMode="none" truncate>
          <Show when={copyRow()} fallback={`${" ".repeat(MARK)}${lines()[1]}`}>
            <Span>{" ".repeat(MARK)}</Span>
            <Span fg={t.accent}>⏎</Span>
            <Span fg={t.muted}> copy the command</Span>
          </Show>
        </text>
      </box>
    );
  };

  if (props.compact) return compactTray();
  return (
    <box flexShrink={0} marginBottom={1} flexDirection="column">
      <box
        flexDirection="row"
        justifyContent="space-between"
        paddingLeft={GUTTER}
        paddingRight={GUTTER}
        backgroundColor={t.accentBand}
        onMouseDown={() => props.onFocus()}
      >
        <text wrapMode="none" truncate>
          <Chip text="›" bg={t.accent} />
          <Span> </Span>
          <Bold fg={t.accent}>{BAND_TITLE}</Bold>
        </text>
        <text wrapMode="none" flexShrink={0}>
          <Show when={right().dots}>
            <Span fg={t.accent}>{right().dots}</Span>
            <Span>{"   "}</Span>
          </Show>
          <Span fg={t.muted}>{position()}</Span>
          <Show when={right().hint}>
            <Span fg={t.subtle}>{`  ${right().hint}`}</Span>
          </Show>
        </text>
      </box>
      <box
        paddingLeft={GUTTER}
        paddingRight={GUTTER}
        backgroundColor={t.raised}
        flexDirection="column"
      >
        <Show
          when={cards()}
          fallback={
            <For each={props.steps}>
              {(step, i) => {
                const lit = () => props.focused && i() === props.cursor;
                const hover = useHover();
                return (
                  <box
                    flexDirection="row"
                    justifyContent="space-between"
                    backgroundColor={lit() ? t.sel : hover.hovered() ? t.hover : t.raised}
                    onMouseDown={() => props.onPick(i())}
                    {...hover.handlers}
                  >
                    <box flexDirection="row" flexShrink={1}>
                      <text fg={lit() ? t.fg : t.muted} flexShrink={0}>
                        {`${i() + 1}`.padEnd(Math.max(MARK, `${count()}`.length + 1))}
                      </text>
                      <text fg={lit() ? t.fg : t.muted} flexShrink={1}>
                        {shown(step)}
                      </text>
                    </box>
                    <Show when={lit() && firstCommand(step) !== undefined}>
                      <text fg={t.subtle} flexShrink={0}>
                        {"  ⏎ copy"}
                      </text>
                    </Show>
                  </box>
                );
              }}
            </For>
          }
        >
          <box flexDirection="row">
            <Index each={props.steps}>{(step, i) => card(step, () => i)}</Index>
          </box>
        </Show>
      </box>
    </box>
  );
}
