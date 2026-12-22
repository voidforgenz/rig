import type { JSX } from "@opentui/solid";
import { For } from "solid-js";
import { shimmer } from "./motion.ts";
import { useTheme } from "./theme-context.ts";

/**
 * Coloured inline text. OpenTUI 0.8.1 ignores `fg`/`bg` set directly on `<span>`/`<b>`; colours
 * only apply through `style` (`SpanProps` in @opentui/solid src/types/elements.d.ts).
 */
export interface SpanProps {
  fg?: string;
  bg?: string;
  /** Strike the text through. */
  strike?: boolean;
  children?: JSX.Element;
}

export function Span(props: SpanProps) {
  return (
    <span style={{ fg: props.fg, bg: props.bg, strikethrough: props.strike }}>
      {props.children}
    </span>
  );
}

export function Bold(props: SpanProps) {
  return <b style={{ fg: props.fg, bg: props.bg }}>{props.children}</b>;
}

/** A bold label on a coloured background, padded by one cell each side. */
export function Chip(props: { text: string; bg: string; fg?: string }) {
  const t = useTheme();
  return <b style={{ fg: props.fg ?? t.bg, bg: props.bg }}>{` ${props.text} `}</b>;
}

/** A running label: `base` text with a highlight sweeping across it while motion is on. */
export function Shimmer(props: {
  text: string;
  frame: number;
  motion: boolean;
  base: string;
  hi: string;
}) {
  const t = useTheme();
  return (
    <For each={shimmer(t, props.text, props.frame, props.base, props.hi, props.motion)}>
      {(run) => <Span fg={run.fg}>{run.text}</Span>}
    </For>
  );
}
