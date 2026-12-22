/** /local, and the model picker on a local tab: the configured local models. */
import { batch, createSignal } from "solid-js";
import type { LocalModelRow } from "../actions.ts";
import type { RigWindow } from "../model/docked.ts";
import { listKeys } from "../model/list-keys.ts";
import type { Shell } from "../shell.ts";
import { Docked, hints } from "./docked-window.tsx";
import { ListBody } from "./list.tsx";

/** "18.6 GB · downloaded": an unknown size shows nothing, and so does an unknown state. */
function modelDetail(m: LocalModelRow): string {
  const parts = [
    m.size === undefined || m.size <= 0 ? undefined : `${(m.size / 1e9).toFixed(1)} GB`,
    m.downloaded === undefined ? undefined : m.downloaded ? "downloaded" : "not downloaded",
  ].filter((p) => p !== undefined);
  return parts.join(" · ");
}

/** `open` starts a new tab on the chosen model; `switch` restarts the active local tab on it. */
export function localModelWindow(shell: Shell, intent: "open" | "switch"): RigWindow {
  const { actions, active, docked } = shell;
  const [cursor, setCursor] = createSignal(0);
  const [items, setItems] = createSignal<LocalModelRow[]>();
  const [error, setError] = createSignal<string>();
  const [unavailable, setUnavailable] = createSignal<string>();
  actions
    .localModels()
    .then((found) => {
      const wanted = intent === "switch" ? active.localModel() : found.preferred;
      batch(() => {
        setItems(found.models);
        setCursor(
          Math.max(
            0,
            found.models.findIndex((m) => m.name === wanted),
          ),
        );
        setUnavailable(found.unavailable);
      });
      // Sizes and downloaded state arrive one by one; the rows are already on screen.
      for (const detail of found.details ?? []) {
        void detail.then(
          (row) => setItems((all) => all?.map((m) => (m.name === row.name ? { ...m, ...row } : m))),
          () => {},
        );
      }
    })
    .catch((failure: unknown) =>
      batch(() => {
        setItems([]);
        setError(failure instanceof Error ? failure.message : String(failure));
      }),
    );
  const note = () => {
    if (error()) return `Couldn't list local models: ${error()}`;
    if (unavailable()) return unavailable();
    if (items() === undefined) return "Loading models…";
    if (items()?.length === 0) {
      return "No local models configured. Add one to local.models in config.toml.";
    }
    return intent === "switch" && active.busy()
      ? "Cancel the running turn before switching models."
      : undefined;
  };
  const choose = () => {
    const chosen = items()?.[cursor()]?.name;
    if (chosen === undefined) return;
    if (intent === "open") {
      docked.close();
      actions.openLocal(chosen);
    } else if (!active.busy()) {
      docked.close();
      if (chosen !== active.localModel()) actions.switchLocalModel(chosen);
    }
  };
  return {
    kind: "localModel",
    onKey(key) {
      if (listKeys(key, items()?.length ?? 0, cursor(), setCursor)) return;
      if (key.name === "return") choose();
    },
    view: () => (
      <Docked
        shell={shell}
        title="local model"
        footer={hints(shell, `↑↓ move · enter ${intent === "open" ? "open" : "restart on it"}`)}
      >
        <ListBody
          rows={(items() ?? []).map((m) => ({
            label: m.label ?? m.name,
            detail: modelDetail(m),
            marked: intent === "switch" && m.name === active.localModel(),
          }))}
          cursor={cursor()}
          note={note()}
          onPick={(row) => {
            setCursor(row);
            docked.focus();
            choose();
          }}
        />
      </Docked>
    ),
  };
}
