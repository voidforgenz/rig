/** Focus moves Rig makes on its own, and never while the user is typing. */
import { createEffect, on } from "solid-js";
import type { ActiveSession } from "./active-session.ts";
import type { FocusModel } from "./docked.ts";
import type { Tray } from "./tray.ts";

export function autoFocus(opts: {
  active: ActiveSession;
  focus: FocusModel;
  tray: Tray;
  inputEmpty(): boolean;
}): void {
  const { active, tray, inputEmpty } = opts;
  const { focus, setFocus, docked } = opts.focus;
  createEffect(
    on(
      () => active.requests().length,
      (count, previous) => {
        if (docked.window()) return;
        // Requests come first; once answered, the tray is next.
        if (count === 0) {
          setFocus(focus() === "window" && tray.shown() && inputEmpty() ? "tray" : "input");
        } else if ((previous ?? 0) === 0 && inputEmpty()) setFocus("window");
      },
    ),
  );
  // A new tray takes focus like a request, when nothing is docked.
  createEffect(
    on([active.tabId, tray.shownKey], ([tabId, key], previous) => {
      const sameTab = previous === undefined || previous[0] === tabId;
      if (key === previous?.[1] && sameTab) return;
      tray.setCursor(0);
      if (focus() === "tray" && (key === undefined || !sameTab)) setFocus("input");
      else if (key !== undefined && sameTab && focus() === "input") {
        const covered = docked.window() !== undefined || active.firstRequest() !== undefined;
        if (inputEmpty() && !covered) setFocus("tray");
      }
    }),
  );
}
