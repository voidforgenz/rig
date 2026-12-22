/** A section's title row, open (with its body) or folded to a pill. */
import { For, type JSX, Show } from "solid-js";
import type { SectionId } from "../../persist/layout.ts";
import { stripe } from "../../text/format.ts";
import { useHover } from "../theme/hover.ts";
import { GUTTER } from "../theme/spacing.ts";
import { Bold, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { panelRowId, titleId } from "./nav.ts";
import type { Segment } from "./section.ts";

/** Wider than any panel (`PANEL_MAX_WIDTH`): the title's rule is clipped to the row, never wrapped. */
const RULE = stripe(120);

/** A title row's background: the cursor's `sel`, then hover, then its alarm band, else none. */
function useTitleBg(selected: () => boolean, alarm: () => "warn" | "danger" | undefined) {
  const t = useTheme();
  const hover = useHover();
  const band = () =>
    alarm() === "warn" ? t.warnBand : alarm() === "danger" ? t.dangerBand : "transparent";
  const bg = () => (selected() ? t.sel : hover.hovered() ? t.hover : band());
  return { bg, hover };
}

/** The stripe that fills a title row after its name and keys, in `border`. */
function Rule() {
  const t = useTheme();
  return (
    <box flexGrow={1} flexShrink={1} flexBasis={0} height={1} overflow="hidden" marginX={1}>
      <text wrapMode="none" fg={t.border}>
        {RULE}
      </text>
    </box>
  );
}

/**
 * Flat sections: a title row (lowercase name in `nameFg`, on an alarm band when warn or danger, a stripe rule, the key at the right),
 * then the body (text at `TEXT`) with one blank row above and below. No outlines, no bands.
 */
export function Section(props: {
  id: SectionId;
  name: string;
  /** The name's colour: its tone when warn or danger, else its owner's. */
  nameFg: string;
  /** The tone behind the title row's band, when warn or danger. */
  alarm?: "warn" | "danger" | undefined;
  keys?: Segment[] | undefined;
  /** The panel cursor is on this section's title. */
  selected: boolean;
  /** Frames since it opened, while it unfolds: one body row per frame. */
  unfold?: number | undefined;
  onToggle(): void;
  children: JSX.Element;
}) {
  const t = useTheme();
  const { bg, hover } = useTitleBg(
    () => props.selected,
    () => props.alarm,
  );
  return (
    <box flexDirection="column" flexShrink={0}>
      <box
        id={panelRowId(titleId(props.id))}
        flexDirection="row"
        paddingLeft={GUTTER}
        paddingRight={GUTTER}
        backgroundColor={bg()}
        onMouseDown={() => props.onToggle()}
        {...hover.handlers}
      >
        <text wrapMode="none" flexShrink={0}>
          <Span fg={t.subtle}>{"▾ "}</Span>
          <Bold fg={props.nameFg}>{props.name}</Bold>
        </text>
        <Rule />
        <Show when={props.keys?.length}>
          <text wrapMode="none" truncate flexShrink={1}>
            <For each={props.keys}>
              {(s) =>
                s.bold ? (
                  <Bold fg={s.fg ?? t.muted}>{s.text}</Bold>
                ) : (
                  <Span fg={s.fg ?? t.muted}>{s.text}</Span>
                )
              }
            </For>
          </text>
        </Show>
      </box>
      <box
        paddingLeft={GUTTER}
        paddingRight={GUTTER}
        paddingY={1}
        flexDirection="column"
        // Set both every frame: a spread that drops the keys never clears the clip (blank body).
        overflow={props.unfold === undefined ? "visible" : "hidden"}
        maxHeight={props.unfold === undefined ? undefined : props.unfold + 3}
      >
        {props.children}
      </box>
    </box>
  );
}

/** One collapsed section: the same title row, with its key straight after the name. */
export function Pill(props: {
  id: SectionId;
  name: string;
  keys?: Segment[] | undefined;
  /** The name's colour: its tone when warn or danger, else its owner's. */
  nameFg: string;
  /** The tone behind the title row's band, when warn or danger. */
  alarm?: "warn" | "danger" | undefined;
  selected: boolean;
  onToggle(): void;
}) {
  const t = useTheme();
  const { bg, hover } = useTitleBg(
    () => props.selected,
    () => props.alarm,
  );
  return (
    <box
      id={panelRowId(titleId(props.id))}
      flexDirection="row"
      flexShrink={0}
      paddingLeft={GUTTER}
      paddingRight={GUTTER}
      backgroundColor={bg()}
      onMouseDown={() => props.onToggle()}
      {...hover.handlers}
    >
      <text wrapMode="none" truncate flexShrink={1}>
        <Span fg={t.subtle}>{"▸ "}</Span>
        <Bold fg={props.nameFg}>{props.name}</Bold>
        <Span> </Span>
        <Show when={props.keys?.length} fallback={<Span fg={t.subtle}>none yet</Span>}>
          <For each={props.keys}>
            {(k) => (
              <Span fg={k.fg === t.warn || k.fg === t.danger || k.fg === t.ok ? k.fg : t.subtle}>
                {k.text}
              </Span>
            )}
          </For>
        </Show>
      </text>
      <Rule />
    </box>
  );
}
