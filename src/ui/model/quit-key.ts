import { type Accessor, createSignal, onCleanup } from "solid-js";

const HINT_MS = 2000;

/** Ctrl+C twice quits: the first press arms it, and says so for as long as it holds. */
export function createQuitKey(press: () => "armed" | "exiting"): {
  armed: Accessor<boolean>;
  press(): void;
} {
  const [armed, setArmed] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  return {
    armed,
    press() {
      if (press() !== "armed") return;
      setArmed(true);
      clearTimeout(timer);
      timer = setTimeout(() => setArmed(false), HINT_MS);
    },
  };
}
