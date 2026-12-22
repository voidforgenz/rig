/** Which part of the screen has the keys, and the window the user has open. */
import type { KeyEvent } from "@opentui/core";
import { type Accessor, createSignal, type JSX } from "solid-js";

export type Focus = "input" | "window" | "panel" | "strip" | "tray";

/**
 * A window docked above the input. It stays on top of the agent's requests until closed. Each one
 * lives in its own file in `ui/windows/`, and keeps its own state: Rig only knows this much.
 */
export interface RigWindow {
  kind: string;
  view(): JSX.Element;
  /** A key pressed while the window has focus. Esc goes to `onEscape`. */
  onKey(key: KeyEvent): void;
  /** Esc, focused or not. True when the window dealt with it; otherwise it closes. */
  onEscape?(focused: boolean): boolean;
  /** It has a text area, so typed keys reach that as well as `onKey`. */
  typing?: boolean;
  /** Where focus goes on closing, when not to the input or a waiting request. */
  focusAfter?(): Focus | undefined;
}

export interface Docked {
  /** The open window. */
  window: Accessor<RigWindow | undefined>;
  /** The open window has the keys. */
  focused(): boolean;
  /** Gives the docked window, or a request, the keys. */
  focus(): void;
  /** Opens a window, in place of any other, and focuses it. */
  open(window: RigWindow): void;
  /** Opens a window without giving it the keys. */
  dock(window: RigWindow): void;
  close(): void;
}

export interface FocusModel {
  focus: Accessor<Focus>;
  setFocus(to: Focus): void;
  docked: Docked;
}

export function createFocus(from: {
  /** The agent is waiting on a permission, plan or question. */
  requested(): boolean;
  /** The input holds no text. */
  inputEmpty(): boolean;
}): FocusModel {
  const [focus, setFocus] = createSignal<Focus>("input");
  const [window, setWindow] = createSignal<RigWindow>();
  return {
    focus,
    setFocus,
    docked: {
      window,
      focused: () => focus() === "window",
      focus: () => void setFocus("window"),
      open(w) {
        setWindow(w);
        setFocus("window");
      },
      dock(w) {
        setWindow(w);
        if (focus() === "window") setFocus("input");
      },
      close() {
        const closing = window();
        setWindow(undefined);
        const next = closing?.focusAfter?.();
        if (next) return void setFocus(next);
        setFocus(from.requested() && from.inputEmpty() ? "window" : "input");
      },
    },
  };
}
