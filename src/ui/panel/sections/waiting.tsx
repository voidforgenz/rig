/** WAITING ON YOU: every tab's permissions, plans and questions. Shown only while there are any. */

import { For, Show } from "solid-js";
import { clip } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { Span } from "../../theme/span.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import { oneLine } from "../../transcript/tool-label.ts";
import type { PanelSection, SectionProps } from "../section.ts";

function Body(props: SectionProps) {
  const t = useTheme();
  const { show, command } = useDisplay();
  return (
    <For each={props.panel.waiting}>
      {(row) => (
        <box flexDirection="column">
          <text wrapMode="none">
            <Span fg={row.request.kind === "permission" ? t.warn : t.accent}>
              {row.request.kind === "permission" ? "! " : "● "}
            </Span>
            <Span fg={t.fg}>
              {clip(
                `${show(row.tab)} · ${row.request.kind === "permission" ? command(oneLine(row.request.title)) : show(oneLine(row.request.title))}`,
                props.inner,
              )}
            </Span>
          </text>
          <Show when={row.here && row === props.panel.waiting.find((r) => r.here)}>
            <text fg={t.muted}>
              {props.panel.windowFocused ? "  in chat · focused" : "  in chat · tab to answer"}
            </text>
          </Show>
        </box>
      )}
    </For>
  );
}

export const waitingSection: PanelSection = {
  name: "waiting on you",
  owner: "you",
  quiet: () => false,
  tone: (panel) => (panel.waiting.some((r) => r.request.kind === "permission") ? "warn" : "accent"),
  keys: (panel, { t }) => [{ text: String(panel.waiting.length), fg: t.fg, bold: true }],
  Body,
};
