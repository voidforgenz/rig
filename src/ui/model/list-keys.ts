import type { KeyEvent } from "@opentui/core";

/** Up and down in a list of `size` rows, wrapping. True when the key was one of them. */
export function listKeys(
  key: KeyEvent,
  size: number,
  cursor: number,
  apply: (cursor: number) => void,
): boolean {
  if (key.name !== "up" && key.name !== "down") return false;
  const step = key.name === "up" ? -1 : 1;
  apply((cursor + step + size) % Math.max(1, size));
  return true;
}
