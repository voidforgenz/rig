import { type Accessor, type JSX, Show } from "solid-js";
import { GUTTER } from "../theme/spacing.ts";
import { Span } from "../theme/span.tsx";

/**
 * A plain thread row (everything but the chat bubbles): indent, an optional status glyph, then
 * the content. `band` tints the full row.
 */
export function LineRow(props: {
  glyph?: { char: string; fg: string } | undefined;
  band?: string | undefined;
  children: JSX.Element;
}): JSX.Element {
  return (
    <box
      flexDirection="row"
      backgroundColor={props.band}
      paddingLeft={GUTTER}
      paddingRight={GUTTER}
    >
      <Show when={props.glyph}>
        {(glyph: Accessor<{ char: string; fg: string }>) => (
          <text wrapMode="none" flexShrink={0}>
            <Span fg={glyph().fg}>{`${glyph().char} `}</Span>
          </text>
        )}
      </Show>
      <box flexGrow={1} flexShrink={1} flexDirection="column">
        {props.children}
      </box>
    </box>
  );
}
