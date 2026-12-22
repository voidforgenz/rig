/** Closing a tab or reloading Rig while a turn runs asks first. */

import type { RigWindow } from "../model/docked.ts";
import type { Shell } from "../shell.ts";
import { Indent } from "../theme/indent.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { Docked } from "./docked-window.tsx";

function confirmWindow(
  shell: Shell,
  ask: { kind: string; title: string; question: string; footer: string; yes(): void },
): RigWindow {
  const { docked } = shell;
  return {
    kind: ask.kind,
    onKey(key) {
      if (key.sequence === "y") {
        docked.close();
        ask.yes();
      } else if (key.sequence === "n") docked.close();
    },
    view: () => {
      const t = useTheme();
      return (
        <Docked shell={shell} title={ask.title} tint="warn" footer={ask.footer}>
          <Indent>
            <text fg={t.fg} marginBottom={1}>
              {ask.question}
            </text>
          </Indent>
        </Docked>
      );
    },
  };
}

export function requestClose(shell: Shell): void {
  const { actions, active, docked } = shell;
  if (!active.busy()) {
    actions.closeTab();
    return;
  }
  docked.open(
    confirmWindow(shell, {
      kind: "confirmClose",
      title: "close tab",
      question: "Close this tab? A turn is running and will be cancelled.",
      footer: "y close · n keep",
      yes: () => actions.closeTab(),
    }),
  );
}

/** A turn runs in some tab. A reload ends every tab's adapter, and so cancels it. */
export const turnRunning = ({ active }: Shell): boolean =>
  active.busy() || active.tabs.tabs().tabs.some((tab) => tab.status === "running");

export function requestReload(shell: Shell): void {
  const { actions, docked } = shell;
  if (!turnRunning(shell)) {
    actions.reload();
    return;
  }
  docked.open(
    confirmWindow(shell, {
      kind: "confirmReload",
      title: "reload rig",
      question: "Reload Rig? A turn is running and will be cancelled.",
      footer: "y reload · n keep",
      yes: () => actions.reload(),
    }),
  );
}
