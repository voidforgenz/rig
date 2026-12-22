/** CHANGES: the files Claude edited, with their diff sizes. */

import { For, Show } from "solid-js";
import { basename, lastSegments } from "../../../platform/paths.ts";
import { clip, diffBar, pad } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { Indent } from "../../theme/indent.tsx";
import { Span } from "../../theme/span.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import type { PanelSection, SectionProps } from "../section.ts";

/** Files shown at once; the rest are counted. */
const CHANGE_ROWS = 6;

/** A file's name for a row: its last path segment, plus the parent dir when another file shares it. */
export function changeNames(
  paths: readonly string[],
  platform: NodeJS.Platform = process.platform,
): string[] {
  const base = (p: string) => basename(p, platform);
  const seen = new Map<string, number>();
  for (const p of paths) seen.set(base(p), (seen.get(base(p)) ?? 0) + 1);
  return paths.map((p) => ((seen.get(base(p)) ?? 0) > 1 ? lastSegments(p, 2, platform) : base(p)));
}

/** One changed file: its name, then its diff ticks at the right (added `claude`, removed `danger`). */
function ChangeRow(props: { inner: number; name: string; added: number; removed: number }) {
  const t = useTheme();
  const { show } = useDisplay();
  const ticks = () => diffBar(props.added, props.removed);
  const bar = () => ticks().added.length + ticks().removed.length;
  const name = () => clip(show(props.name), Math.max(1, props.inner - bar() - 1));
  return (
    <Indent>
      <text wrapMode="none">
        <Span fg={t.fg}>{pad(name(), Math.max(0, props.inner - bar()))}</Span>
        <Span fg={t.claude}>{ticks().added}</Span>
        <Span fg={t.danger}>{ticks().removed}</Span>
      </text>
    </Indent>
  );
}

function Body(props: SectionProps) {
  const t = useTheme();
  const shown = () => props.panel.changes.slice(0, CHANGE_ROWS);
  const labels = () => changeNames(props.panel.changes.map((f) => f.path));
  return (
    <>
      <For each={shown()}>
        {(f, i) => (
          <ChangeRow
            inner={props.inner}
            name={labels()[i()] ?? f.path}
            added={f.added}
            removed={f.removed}
          />
        )}
      </For>
      <Show when={props.panel.changes.length > CHANGE_ROWS}>
        <Indent>
          <text fg={t.subtle}>{`+${props.panel.changes.length - CHANGE_ROWS} more`}</text>
        </Indent>
      </Show>
    </>
  );
}

export const changesSection: PanelSection = {
  name: "changes",
  owner: "claude",
  empty: "files Claude edits land here",
  quiet: (panel) => panel.changes.length === 0,
  keys(panel, { t }) {
    if (panel.changes.length === 0) return undefined;
    const total = (side: "added" | "removed") => panel.changes.reduce((n, f) => n + f[side], 0);
    return [
      { text: `+${total("added")}`, fg: t.claude },
      { text: ` \u2212${total("removed")}`, fg: t.danger },
    ];
  },
  Body,
};
