import { type Accessor, createEffect, createSignal } from "solid-js";
import type { RunSummary } from "../../persist/run-summaries.ts";
import type { RunActions } from "../actions.ts";
import { START_RUNS } from "../windows/start-screen.tsx";

/** Each tab's recent runs, fetched the first time its start screen shows. */
export function createStartRuns(
  tabId: Accessor<string>,
  shown: () => boolean,
  actions: Pick<RunActions, "listRuns">,
): () => RunSummary[] | undefined {
  const [byTab, setByTab] = createSignal<Record<string, RunSummary[]>>({});
  const asked = new Set<string>();
  createEffect(() => {
    const id = tabId();
    if (!shown() || id === "" || asked.has(id)) return;
    asked.add(id);
    actions
      .listRuns(START_RUNS)
      .catch(() => [] as RunSummary[])
      .then((runs) => setByTab((all) => ({ ...all, [id]: runs })));
  });
  return () => byTab()[tabId()];
}
