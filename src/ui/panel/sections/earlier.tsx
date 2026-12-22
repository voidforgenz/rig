/** EARLIER: the prompts sent so far; a click scrolls the chat to one. */

import { For, Show } from "solid-js";
import { clip } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { useHover } from "../../theme/hover.ts";
import { Indent } from "../../theme/indent.tsx";
import { Bold, Span } from "../../theme/span.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import type { PanelSection, SectionProps } from "../section.ts";

/** Prompts shown at once, newest; the rest are counted. */
const TURN_ROWS = 6;

/**
 * One sent prompt: its number in `you`, then its first line; the current turn in bold. A click
 * scrolls the chat to it.
 */
function TurnRow(props: {
  inner: number;
  n: number;
  text: string;
  current: boolean;
  onClick?(): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const text = () => clip(show(props.text), props.inner - 3);
  const hover = useHover();
  const bg = () => (hover.hovered() ? t.hover : undefined);
  return (
    <Indent>
      <text wrapMode="none" onMouseDown={() => props.onClick?.()} {...hover.handlers}>
        <Bold fg={t.you} bg={bg()}>
          {String(props.n).padStart(2, "0")}
        </Bold>
        <Span fg={t.fg} bg={bg()}>
          {" "}
        </Span>
        <Show
          when={props.current}
          fallback={
            <Span fg={t.fg} bg={bg()}>
              {text()}
            </Span>
          }
        >
          <Bold fg={t.fg} bg={bg()}>
            {text()}
          </Bold>
        </Show>
      </text>
    </Indent>
  );
}

function Body(props: SectionProps) {
  const t = useTheme();
  return (
    <>
      <Show when={props.panel.turns.length > TURN_ROWS}>
        <Indent>
          <text fg={t.subtle}>{`+${props.panel.turns.length - TURN_ROWS} earlier`}</text>
        </Indent>
      </Show>
      <For each={props.panel.turns.slice(-TURN_ROWS)}>
        {(row) => (
          <TurnRow
            inner={props.inner}
            n={row.n}
            text={row.text}
            current={row.current}
            onClick={() => props.panel.onTurn?.(row.key)}
          />
        )}
      </For>
    </>
  );
}

export const earlierSection: PanelSection = {
  name: "earlier",
  owner: "you",
  empty: "your prompts stack up here",
  quiet: (panel) => panel.turns.length === 0,
  keys: ({ turns }) =>
    turns.length
      ? [{ text: `${turns.length} ${turns.length === 1 ? "turn" : "turns"}` }]
      : undefined,
  Body,
};
