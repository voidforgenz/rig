/** An offer Rig makes on its own, once, when nothing else is docked. */
import { createEffect, untrack } from "solid-js";
import type { RigWindow } from "../model/docked.ts";
import type { Shell } from "../shell.ts";

/**
 * Docks the window `offer` gives, once per run, when no window and no request is up. A request
 * outranks it: it steps aside and is offered again once the request is answered.
 */
export function offerOnce(
  shell: Shell,
  kind: string,
  offer: () => (() => RigWindow) | undefined,
): void {
  const { active, docked } = shell;
  let offered = false;
  createEffect(() => {
    const window = offer();
    const open = docked.window();
    const blocked = active.firstRequest() !== undefined;
    untrack(() => {
      if (open?.kind === kind && blocked) {
        offered = false;
        docked.close();
        return;
      }
      if (offered || !window || open || blocked) return;
      offered = true;
      // Never focused on its own: a key typed ahead at launch, or meant for a request that was
      // just answered, must not answer it. Only a tab or a click focuses it.
      docked.dock(window());
    });
  });
}
