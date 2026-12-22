/** The offer to install the Claude Code plugins /do calls. */

import { pluginOfferText } from "../../bundle/plugin-offer.ts";
import type { RigWindow } from "../model/docked.ts";
import type { Shell } from "../shell.ts";
import { Indent } from "../theme/indent.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { Docked, hints } from "./docked-window.tsx";
import { offerOnce } from "./offer.ts";

function pluginOfferWindow(shell: Shell): RigWindow {
  const { docked } = shell;
  const answer = (install: boolean) => {
    docked.close();
    const offer = shell.pluginOffer();
    if (install) offer?.install();
    else offer?.decline();
  };
  return {
    kind: "pluginOffer",
    // Only a focused esc is an answer; an unfocused one just puts the offer away for this run.
    onEscape(focused) {
      if (focused) answer(false);
      return focused;
    },
    onKey(key) {
      if (key.sequence === "y" || key.name === "return") answer(true);
      else if (key.sequence === "n") answer(false);
    },
    view: () => {
      const t = useTheme();
      return (
        <Docked
          shell={shell}
          title="claude code plugins"
          chip="?"
          footer={docked.focused() ? "y install · n/esc don't ask again" : hints(shell)}
        >
          <Indent>
            <text fg={t.fg} wrapMode="word" marginBottom={1}>
              {pluginOfferText(shell.pluginOffer()?.names ?? [])}
            </text>
          </Indent>
        </Docked>
      );
    },
  };
}

/** Offered once per run, by the same rules as the project config's trust. */
export function offerPlugins(shell: Shell): void {
  offerOnce(shell, "pluginOffer", () =>
    shell.pluginOffer() ? () => pluginOfferWindow(shell) : undefined,
  );
}
