/** Hover state for one clickable element (highlight what the pointer is on). */
import { createSignal } from "solid-js";

export function useHover() {
  const [hovered, setHovered] = createSignal(false);
  return {
    hovered,
    /** Spread onto the element. */
    handlers: { onMouseOver: () => setHovered(true), onMouseOut: () => setHovered(false) },
  };
}
