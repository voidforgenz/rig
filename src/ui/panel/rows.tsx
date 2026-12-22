/** Rows more than one section draws. */
import { Show } from "solid-js";
import { clip } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { useHover } from "../theme/hover.ts";
import { Indent } from "../theme/indent.tsx";
import { Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { panelRowId } from "./nav.ts";

/** An empty section: one caption saying what it will hold. */
export function EmptyState(props: { inner: number; caption: string }) {
  const t = useTheme();
  return (
    <Indent>
      <text fg={t.subtle} wrapMode="none">
        {clip(props.caption, props.inner)}
      </text>
    </Indent>
  );
}

/** A row's background: the cursor's, then hover's. */
export function useRowBg(selected: () => boolean) {
  const t = useTheme();
  const hover = useHover();
  const bg = () => (selected() ? t.sel : hover.hovered() ? t.hover : undefined);
  return { bg, handlers: hover.handlers };
}

/**
 * One flag, signal or assumption: selection marker, mark, label, then the subject, muted. A long
 * label wraps under itself; nothing is cut.
 */
export function FlagRow(props: {
  inner: number;
  id: string;
  glyph: string;
  label: string;
  subject?: string;
  selected: boolean;
  mark?: string;
  onClick?(): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const { bg, handlers } = useRowBg(() => props.selected);
  return (
    <box
      id={panelRowId(props.id)}
      flexDirection="row"
      width={props.inner}
      onMouseDown={() => props.onClick?.()}
      {...handlers}
    >
      <text wrapMode="none" flexShrink={0}>
        <Span fg={t.accent} bg={bg()}>
          {props.selected ? "› " : "  "}
        </Span>
        <Span fg={props.glyph} bg={bg()}>
          {`${props.mark ?? "▲"} `}
        </Span>
      </text>
      <text wrapMode="word" flexGrow={1} flexShrink={1} flexBasis={0}>
        <Span fg={t.fg} bg={bg()}>
          {show(props.label)}
        </Span>
        <Show when={props.subject}>
          <Span fg={t.muted} bg={bg()}>{`  ${show(props.subject ?? "")}`}</Span>
        </Show>
      </text>
    </box>
  );
}

/** The `▸ n more` / `▾ show fewer` row under a folding list. */
export function FoldRow(props: { id: string; text: string; selected: boolean; onClick(): void }) {
  const t = useTheme();
  const { bg, handlers } = useRowBg(() => props.selected);
  return (
    <text
      id={panelRowId(props.id)}
      wrapMode="none"
      marginTop={1}
      onMouseDown={() => props.onClick()}
      {...handlers}
    >
      <Span fg={t.accent} bg={bg()}>
        {props.selected ? "› " : "  "}
      </Span>
      <Span fg={t.muted} bg={bg()}>
        {props.text}
      </Span>
    </text>
  );
}
