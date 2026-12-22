/** /mode and /model: one of the choices the session offers. */
import { createSignal } from "solid-js";
import type { ConfigOption } from "../../state/events.ts";
import type { RigWindow } from "../model/docked.ts";
import { listKeys } from "../model/list-keys.ts";
import type { Shell } from "../shell.ts";
import { Docked, hints } from "./docked-window.tsx";
import { ListBody, type ListRow } from "./list.tsx";
import { localModelWindow } from "./local-model.tsx";

const choiceRows = (option: ConfigOption | undefined): ListRow[] =>
  (option?.options ?? []).map((c) => ({
    label: c.name,
    ...(c.description ? { detail: c.description, detailCells: 50 } : {}),
    marked: c.value === option?.currentValue,
  }));

const currentIndex = (option: ConfigOption | undefined) =>
  Math.max(0, option?.options.findIndex((c) => c.value === option.currentValue) ?? 0);

/** Shift+Tab order, as in Claude Code; bypass is reachable only through /mode. */
const MODE_CYCLE = ["default", "acceptEdits", "plan", "auto"];

export function cycleMode(shell: Shell): void {
  const mode = shell.active.option("mode");
  if (!mode) return;
  const offered = MODE_CYCLE.filter((m) => mode.options.some((c) => c.value === m));
  if (offered.length === 0) return;
  const next = offered[(offered.indexOf(mode.currentValue) + 1) % offered.length];
  if (next && next !== mode.currentValue) shell.actions.setConfigOption("mode", next);
}

export function modeWindow(shell: Shell): RigWindow {
  const { actions, active, docked } = shell;
  const mode = () => active.option("mode");
  const [cursor, setCursor] = createSignal(currentIndex(mode()));
  const choose = () => {
    docked.close();
    const value = mode()?.options[cursor()]?.value;
    if (value !== undefined && value !== mode()?.currentValue) {
      actions.setConfigOption("mode", value);
    }
  };
  return {
    kind: "mode",
    onKey(key) {
      if (listKeys(key, mode()?.options.length ?? 0, cursor(), setCursor)) return;
      if (key.name === "return") choose();
    },
    view: () => (
      <Docked shell={shell} title="mode" footer={hints(shell, "↑↓ move · enter apply")}>
        <ListBody
          rows={choiceRows(mode())}
          cursor={cursor()}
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

/** Claude's models and effort; a local tab lists the local models instead. */
export function modelWindow(shell: Shell): RigWindow {
  const { actions, active, docked } = shell;
  if (active.localModel() !== undefined) return localModelWindow(shell, "switch");
  const model = () => active.option("model");
  const effort = () => active.option("effort");
  const [cursor, setCursor] = createSignal(currentIndex(model()));
  const [picked, setPicked] = createSignal(effort()?.currentValue);
  const effortName = () =>
    effort()?.options.find((c) => c.value === (picked() ?? effort()?.currentValue))?.name;
  const choose = () => {
    docked.close();
    const value = model()?.options[cursor()]?.value;
    if (value !== undefined && value !== model()?.currentValue) {
      actions.setConfigOption("model", value);
    }
    const level = picked();
    if (effort() && level && level !== effort()?.currentValue) {
      actions.setConfigOption("effort", level);
    }
  };
  return {
    kind: "model",
    onKey(key) {
      if (listKeys(key, model()?.options.length ?? 0, cursor(), setCursor)) return;
      if (key.name === "left" || key.name === "right") {
        const levels = effort()?.options ?? [];
        const at = levels.findIndex((c) => c.value === (picked() ?? effort()?.currentValue));
        const step = key.name === "left" ? -1 : 1;
        const next = levels[(at + step + levels.length) % levels.length];
        if (next) setPicked(next.value);
      } else if (key.name === "return") choose();
    },
    view: () => (
      <Docked
        shell={shell}
        title="model"
        footer={hints(shell, `↑↓ model${effort() ? " · ←→ effort" : ""} · enter apply`)}
      >
        <ListBody
          rows={choiceRows(model())}
          cursor={cursor()}
          extra={effort() ? `Effort  ‹ ${effortName() ?? ""} ›` : undefined}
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
