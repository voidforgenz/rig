/** Housekeeping as the interface uses it: the worker, with its state readable from the screen. */
import { createSignal } from "solid-js";
import { createKeeper, type Keeper } from "../housekeeping/keeper.ts";
import type { Housekeeping } from "../ui/actions.ts";

export function startHousekeeping(
  opts: Parameters<typeof createKeeper>[0],
): Housekeeping & Pick<Keeper, "seen" | "shutdown"> {
  const keeper = createKeeper(opts);
  const [state, setState] = createSignal(keeper.state());
  keeper.subscribe(setState);
  return { ...keeper, state };
}
