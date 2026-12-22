/** The offer to install the plugins /do calls: checked off the start path, shown once known. */
import { type Accessor, createSignal } from "solid-js";
import { declinePluginOffer, installPlugins, pluginsToOffer } from "../bundle/plugin-offer.ts";
import type { ClaudeRun } from "../platform/run.ts";
import { errorMessage } from "../session/controller.ts";
import type { PluginOffer } from "../ui/actions.ts";

export function offerMissingPlugins(opts: {
  home: string;
  run: ClaudeRun;
  warn(message: string): void;
  /** What the install did, for the active tab. */
  notify(notices: string[]): void;
}): Accessor<PluginOffer | undefined> {
  const { home, run, warn } = opts;
  const [pluginOffer, setPluginOffer] = createSignal<PluginOffer>();
  void pluginsToOffer({ home, run, log: warn })
    .then((missing) => {
      if (missing.length === 0) return;
      setPluginOffer({
        names: missing.map((p) => p.name),
        install: () => {
          setPluginOffer(undefined);
          void installPlugins({ plugins: missing, run, log: warn })
            .then(opts.notify)
            .catch((error) => warn(`plugin offer: install: ${errorMessage(error)}`));
        },
        decline: () => {
          setPluginOffer(undefined);
          try {
            declinePluginOffer(home);
          } catch (error) {
            warn(`plugin offer: answer not saved: ${errorMessage(error)}`);
          }
        },
      });
    })
    .catch((error) => warn(`plugin offer: ${errorMessage(error)}`));
  return pluginOffer;
}
