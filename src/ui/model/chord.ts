/** Ctrl+X, the first key of a two-key shortcut. `ui/keys.ts` lists the second ones. */
import { type Accessor, createSignal } from "solid-js";

export interface Chord {
  /** Ctrl+X was pressed, so the next key completes the shortcut or drops it. */
  armed: Accessor<boolean>;
  arm(): void;
  drop(): void;
}

export function createChord(): Chord {
  const [armed, setArmed] = createSignal(false);
  return { armed, arm: () => void setArmed(true), drop: () => void setArmed(false) };
}
