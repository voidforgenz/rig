import type { Theme } from "./theme.ts";

/** Scrollbar in theme colours (OpenTUI's default track is a fixed dark grey). */
export function scrollbarStyle(t: Theme) {
  return { trackOptions: { backgroundColor: t.raised, foregroundColor: t.subtle } };
}
