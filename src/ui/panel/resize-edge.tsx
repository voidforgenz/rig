import { createSignal } from "solid-js";
import { useHover } from "../theme/hover.ts";
import { useTheme } from "../theme/theme-context.ts";

/**
 * A 1-col edge that resizes the column it borders when dragged, `accent` while hovered or dragging.
 * `side` is the border it draws: `left` for the panel (dragging left grows it), `right` for the
 * ticker (dragging right grows it). A box, not text, so pressing it never starts a text selection
 * (which the app would copy on release).
 */
export function ResizeEdge(props: {
  side: "left" | "right";
  width: number;
  clamp(width: number): number;
  onResize(width: number): void;
  onResizeEnd(): void;
}) {
  const t = useTheme();
  const hover = useHover();
  const [drag, setDrag] = createSignal<{ startX: number; startWidth: number }>();
  return (
    <box
      width={1}
      flexShrink={0}
      border={[props.side]}
      borderColor={hover.hovered() || drag() ? t.accent : t.border}
      onMouseDown={(e) => {
        e.preventDefault();
        setDrag({ startX: e.x, startWidth: props.width });
      }}
      onMouseDrag={(e) => {
        const d = drag();
        if (!d) return;
        const moved = props.side === "left" ? d.startX - e.x : e.x - d.startX;
        props.onResize(props.clamp(d.startWidth + moved));
      }}
      onMouseDragEnd={() => {
        if (!drag()) return;
        setDrag(undefined);
        props.onResizeEnd();
      }}
      // A click without movement gets no drag-end; its release still ends the press.
      onMouseUp={() => setDrag(undefined)}
      {...hover.handlers}
    />
  );
}
