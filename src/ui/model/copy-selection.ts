import type { Selection } from "@opentui/core";
import { useRenderer } from "@opentui/solid";
import { onCleanup } from "solid-js";

/**
 * Dragging over text copies it on release. A plain click selects nothing, so it never replaces the
 * clipboard.
 */
export function copyOnRelease(): void {
  const renderer = useRenderer();
  const copy = (selection: Selection) => {
    const text = selection.getSelectedText();
    if (text.trim()) renderer.copyToClipboardOSC52(text);
  };
  renderer.on("selection", copy);
  onCleanup(() => renderer.off("selection", copy));
}
