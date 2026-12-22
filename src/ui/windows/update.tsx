/** /update: finds, downloads and restarts into a newer Rig. */
import { createEffect, Show, untrack } from "solid-js";
import { VERSION } from "../../platform/version.ts";
import type { UpdateProgress } from "../../update/updater.ts";
import type { Updates } from "../actions.ts";
import type { RigWindow } from "../model/docked.ts";
import { useDisplay } from "../redact-context.ts";
import type { Shell } from "../shell.ts";
import { Indent } from "../theme/indent.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { turnRunning } from "./confirm.tsx";
import { Docked, hints } from "./docked-window.tsx";

const megabytes = (bytes: number) => Math.round(bytes / 1_000_000);

function describe(progress: UpdateProgress, others: number, running: boolean): string {
  switch (progress.phase) {
    case "idle":
    case "checking":
      return "Looking for a newer Rig…";
    case "downloading":
      return `Downloading Rig ${progress.version} · ${megabytes(progress.received)} of ${megabytes(progress.total)} MB`;
    case "newest":
      return `Rig ${VERSION} is the newest.`;
    case "manual":
      return `${progress.reason}.`;
    case "failed":
      return `Couldn't update Rig: ${progress.reason}.`;
    case "ready":
      if (others > 0) {
        return `Rig ${progress.version} is ready. ${others === 1 ? "Another Rig is" : `${others} other Rigs are`} open, so it installs the next time you start Rig with no other one open.`;
      }
      return `Rig ${progress.version} is ready. Restart now? Your tabs come back.${running ? " A turn is running and will be cancelled." : ""}`;
  }
}

function updateWindow(shell: Shell, updates: Updates): RigWindow {
  const { actions, docked } = shell;
  const progress = () => updates.status().progress;
  const phase = () => progress().phase;
  let counted: number | undefined;
  /** Counted once when the download is there: it reads the disk. */
  const others = () => {
    if (phase() !== "ready") counted = undefined;
    else counted ??= updates.others();
    return counted ?? 0;
  };
  const canRestart = () => phase() === "ready" && others() === 0;
  const nothingToLose = () =>
    !turnRunning(shell) && shell.inputEmpty() && shell.attachments.pending().length === 0;
  const restart = () => {
    docked.close();
    actions.reload();
  };
  const footer = () => {
    if (canRestart()) return hints(shell, "y restart", "n later");
    if (phase() === "manual") return hints(shell, "enter open the page", "esc close");
    if (phase() === "failed") return hints(shell, "enter try again", "esc close");
    return hints(shell, "esc close");
  };
  return {
    kind: "update",
    onKey(key) {
      const now = progress();
      if (canRestart()) {
        if (key.sequence === "y") restart();
        else if (key.sequence === "n") docked.close();
      } else if (key.name === "return") {
        if (now.phase === "failed") updates.update();
        else if (now.phase === "manual") {
          docked.close();
          actions.openUrl(now.url);
        } else if (now.phase === "newest" || now.phase === "ready") docked.close();
      }
    },
    view: () => {
      const t = useTheme();
      const { show } = useDisplay();
      // Asked for, and nothing to lose: no second question. Decided once, when it becomes ready.
      createEffect(() => {
        if (canRestart() && untrack(nothingToLose)) restart();
      });
      return (
        <Docked shell={shell} title="update rig" footer={footer()}>
          <Indent>
            <text fg={t.fg} wrapMode="word" marginBottom={1}>
              {show(describe(progress(), others(), turnRunning(shell)))}
            </text>
            <Show when={progress().phase === "manual"}>
              <text fg={t.muted} marginBottom={1}>
                {(progress() as { url: string }).url}
              </text>
            </Show>
          </Indent>
        </Docked>
      );
    },
  };
}

export function openUpdate(shell: Shell): void {
  const { updates } = shell;
  if (!updates) {
    shell.actions.notice("This Rig runs from source: pull the newest code, then /reload.");
    return;
  }
  updates.update();
  shell.docked.open(updateWindow(shell, updates));
}
