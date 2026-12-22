/** The offer to trust a project's own config. */
import type { BoxRenderable, ScrollBoxRenderable } from "@opentui/core";
import { createMemo, createSignal, For, Show } from "solid-js";
import { projectSettings } from "../../persist/config.ts";
import type { RigWindow } from "../model/docked.ts";
import { useDisplay } from "../redact-context.ts";
import type { Shell } from "../shell.ts";
import { MARK, NEST } from "../theme/spacing.ts";
import { useTheme } from "../theme/theme-context.ts";
import { requestReload } from "./confirm.tsx";
import { Docked, hints } from "./docked-window.tsx";
import { offerOnce } from "./offer.ts";

/**
 * The untrusted project config's offer: why, then every setting the file would apply
 * (parsed from the exact text boot read) and its warnings. Never raw lines, so nothing hides below
 * comments or padding; a list taller than `height` scrolls and says so.
 */
export function TrustConfigBody(props: {
  text: string;
  height: number;
  scrollRef(box: ScrollBoxRenderable): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const parsed = createMemo(() => projectSettings(props.text));
  // Rows as laid out, wraps included; until measured, one per setting and warning.
  const [measured, setMeasured] = createSignal<number>();
  const rows = () => measured() ?? Math.max(1, parsed().settings.length) + parsed().warnings.length;
  const overflows = () => rows() > props.height;
  let list: BoxRenderable | undefined;
  return (
    <box flexDirection="column" marginBottom={1} paddingLeft={MARK}>
      <text fg={t.fg} wrapMode="word">
        {
          "This project has its own config at .rig/config.toml. Rig ignores it until you trust it, because it can change which models and programs Rig starts."
        }
      </text>
      <scrollbox
        ref={props.scrollRef}
        height={Math.min(rows(), props.height)}
        marginTop={1}
        paddingLeft={NEST}
      >
        <box
          ref={(box: BoxRenderable) => {
            list = box;
          }}
          flexDirection="column"
          onSizeChange={() => list && setMeasured(list.height)}
        >
          <Show
            when={parsed().settings.length > 0}
            fallback={<text fg={t.muted}>{"no valid settings"}</text>}
          >
            <For each={parsed().settings}>
              {(setting) => (
                <text fg={t.muted} wrapMode="char">
                  {show(setting)}
                </text>
              )}
            </For>
          </Show>
          <For each={parsed().warnings}>
            {(warning) => (
              <text fg={t.warn} wrapMode="word">
                {show(warning)}
              </text>
            )}
          </For>
        </box>
      </scrollbox>
      <Show when={overflows()}>
        <text fg={t.subtle}>{`scroll for all ${parsed().settings.length} settings`}</text>
      </Show>
    </box>
  );
}

function trustConfigWindow(shell: Shell, text: string): RigWindow {
  const { actions, docked } = shell;
  let settings: ScrollBoxRenderable | undefined;
  return {
    kind: "trustConfig",
    onKey(key) {
      if (key.name === "up" || key.name === "down") {
        settings?.scrollBy(key.name === "up" ? -1 : 1);
      } else if (key.sequence === "y") {
        docked.close();
        if (actions.trustProjectConfig()) requestReload(shell);
      } else if (key.sequence === "n") docked.close();
    },
    view: () => (
      <Docked
        shell={shell}
        title="project config"
        chip="!"
        tint="warn"
        footer={docked.focused() ? "y trust and reload · n ignore" : hints(shell)}
      >
        <TrustConfigBody
          text={text}
          height={shell.bodyRows()}
          scrollRef={(box) => {
            settings = box;
          }}
        />
      </Docked>
    ),
  };
}

/** Offered once per run; n or esc leaves the config ignored until the next start. */
export function offerTrust(shell: Shell): void {
  const project = shell.projectConfig;
  offerOnce(shell, "trustConfig", () =>
    project && !project.trusted ? () => trustConfigWindow(shell, project.text) : undefined,
  );
}
