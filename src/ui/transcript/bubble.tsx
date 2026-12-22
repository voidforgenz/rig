import type { BoxRenderable } from "@opentui/core";
import { createEffect, createSignal, type JSX, Show } from "solid-js";
import { GUTTER } from "../theme/spacing.ts";
import { Chip, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

/** How much of the pane each side's bubble may take. */
export const BUBBLE_MAX = { you: 0.7, claude: 0.85 } as const;
/** Below this many columns both bubbles may use the full width. */
export const BUBBLE_FULL_BELOW = 60;

const RECEIPTS = { sent: "✓ ", read: "✓✓ read " } as const;

/**
 * A chat bubble: a rounded outline, a title band with the speaker, then the body. Claude's time is
 * on the band; yours is under the bubble with its receipt. Yours sits right, Claude's left; each is as wide as `fit` (its longest line) up to its share of the
 * pane. Sized here rather than by layout: OpenTUI's markdown measures nothing in a shrink-to-fit
 * box. While `streaming` it only grows, so the outline doesn't jump as tokens arrive.
 */
export function Bubble(props: {
  side: "you" | "claude";
  /** Columns the body's longest line needs. */
  fit: number;
  time?: string | undefined;
  /** Before your time: one tick for a prompt that was sent, two once Claude has read it. */
  receipt?: keyof typeof RECEIPTS | undefined;
  /** After your time, under the bubble: what can still be done with the message. */
  buttons?: JSX.Element;
  /** Shown after the label in place of `time` (Claude's live activity while streaming). */
  status?: JSX.Element;
  /** An emoji on the outline's bottom edge, at the left. */
  reaction?: string | undefined;
  /** Columns `status` takes; the bubble is at least wide enough for the band. */
  statusWidth?: number | undefined;
  /** The queued look: everything in subtle tones. */
  muted?: boolean | undefined;
  streaming?: boolean | undefined;
  onMouseDown?: ((e: { x: number; y: number }) => void) | undefined;
  onMouseDrag?: (() => void) | undefined;
  /** `inside` is the columns within the outline, `[from, to)`. */
  onMouseUp?: ((e: { x: number; y: number }, inside: [number, number]) => void) | undefined;
  children: JSX.Element;
}): JSX.Element {
  const t = useTheme();
  const you = () => props.side === "you";
  const [pane, setPane] = createSignal(0);
  const [widest, setWidest] = createSignal(0);
  let outer: BoxRenderable | undefined;
  let shape: BoxRenderable | undefined;
  const ticks = () => (props.receipt ? RECEIPTS[props.receipt] : "");
  /** The band's own text: the chip, then the status or time. */
  const label = () => {
    if (you()) return 5;
    const after = props.status ? (props.statusWidth ?? 0) : (props.time?.length ?? 0);
    return 8 + (after > 0 ? after + 2 : 0);
  };
  /** Outline, then two padding columns, each side. */
  const wanted = () => Math.max(props.fit, label()) + 6;
  createEffect(() => setWidest((w) => (props.streaming ? Math.max(w, wanted()) : 0)));
  const width = () => {
    const room = Math.max(1, pane() - 2 * GUTTER);
    const max = room < BUBBLE_FULL_BELOW ? room : Math.floor(pane() * BUBBLE_MAX[props.side]);
    return Math.min(max, Math.max(wanted(), widest()));
  };
  const band = () => (props.muted ? t.raised : you() ? t.youBand : t.claudeBand);
  const body = () => (props.muted ? t.bg : you() ? t.youBody : t.claudeBody);
  const edge = () => (props.muted ? t.border : you() ? t.youEdge : t.claudeEdge);
  const name = () => (
    <Chip
      text={you() ? "YOU" : "CLAUDE"}
      bg={props.muted ? t.border : you() ? t.you : t.claude}
      fg={props.muted ? t.muted : t.bg}
    />
  );
  const time = () => props.status ?? <Span fg={t.subtle}>{props.time ?? ""}</Span>;
  const gap = () => (props.status || props.time ? "  " : "");
  return (
    <box
      flexDirection="row"
      justifyContent={you() ? "flex-end" : "flex-start"}
      paddingX={GUTTER}
      ref={(b: BoxRenderable) => {
        outer = b;
        setPane(b.width);
      }}
      onSizeChange={() => outer && setPane(outer.width)}
    >
      <box flexDirection="column" flexShrink={0} alignItems={you() ? "flex-end" : "flex-start"}>
        <box flexDirection="column" flexShrink={0} width={width()}>
          <box
            border
            borderStyle="rounded"
            borderColor={edge()}
            flexDirection="column"
            width={width()}
            onMouseDown={props.onMouseDown}
            onMouseDrag={props.onMouseDrag}
            ref={(b: BoxRenderable) => {
              shape = b;
            }}
            onMouseUp={(e: { x: number; y: number }) =>
              shape && props.onMouseUp?.(e, [shape.x + 1, shape.x + shape.width - 1])
            }
          >
            <box
              backgroundColor={band()}
              paddingX={1}
              flexDirection="row"
              justifyContent={you() ? "flex-end" : "flex-start"}
            >
              <text wrapMode="none" truncate>
                {name()}
                <Show when={!you()}>
                  <Span fg={t.subtle}>{gap()}</Span>
                  {time()}
                </Show>
              </text>
            </box>
            <box backgroundColor={body()} paddingX={GUTTER} flexDirection="column">
              {props.children}
            </box>
          </box>
          <Show when={props.reaction}>
            <text position="absolute" bottom={0} left={GUTTER} zIndex={1} wrapMode="none" bg={t.bg}>
              {` ${props.reaction} `}
            </text>
          </Show>
        </box>
        <Show when={you() && (props.receipt || props.time || props.buttons)}>
          <box flexDirection="row" marginRight={1}>
            <text wrapMode="none">
              <Span fg={props.receipt === "read" ? t.claude : t.subtle}>{ticks()}</Span>
              <Span fg={t.subtle}>{props.time ?? ""}</Span>
            </text>
            {props.buttons}
          </box>
        </Show>
      </box>
    </box>
  );
}
