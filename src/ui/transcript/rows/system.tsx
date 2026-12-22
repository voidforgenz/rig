/** Rig's own rows: notices, failures, recaps and what it couldn't place. */

import { For, Show } from "solid-js";
import { isShell } from "../../../detectors/tools.ts";
import { tokens } from "../../../text/format.ts";
import { type Display, useDisplay } from "../../redact-context.ts";
import { MARK } from "../../theme/spacing.ts";
import { useTheme } from "../../theme/theme-context.ts";
import { LineRow } from "../line-row.tsx";
import { type ItemOf, plural, type RowProps } from "../row.ts";
import { oneLine } from "../tool-label.ts";
import { answerLabel } from "./request.tsx";

export function CompactionRow(props: RowProps<"compaction">) {
  const t = useTheme();
  return (
    <LineRow glyph={{ char: "·", fg: t.subtle }}>
      <text fg={t.subtle}>
        {`compacted ${tokens(props.item.preTokens)} → ${tokens(props.item.postTokens)} tokens`}
      </text>
    </LineRow>
  );
}

export function UnrecognisedRow(props: RowProps<"unrecognised">) {
  const t = useTheme();
  return (
    <LineRow glyph={{ char: "·", fg: t.subtle }}>
      <text fg={t.subtle} wrapMode="none" truncate>
        {`unrecognised update (${props.item.source})`}
      </text>
    </LineRow>
  );
}

export function NoticeRow(props: RowProps<"notice">) {
  const t = useTheme();
  const { show } = useDisplay();
  return (
    <LineRow glyph={{ char: "!", fg: t.warn }}>
      <text fg={t.warn}>{show(props.item.message)}</text>
    </LineRow>
  );
}

export function RecapRow(props: RowProps<"recap">) {
  const t = useTheme();
  const { show } = useDisplay();
  return (
    <LineRow glyph={{ char: "·", fg: t.subtle }}>
      <box flexDirection="column">
        <box backgroundColor={t.raised}>
          <text fg={t.muted} wrapMode="none">
            RECAP
          </text>
        </box>
        <box flexDirection="column" paddingTop={1}>
          <Show when={props.item.recap}>
            <text fg={t.muted}>{show(props.item.recap ?? "")}</text>
          </Show>
          <Show when={props.item.loops.length > 0}>
            <box flexDirection="column" marginTop={props.item.recap === undefined ? 0 : 1}>
              <text fg={t.subtle}>Open loops</text>
              <For each={props.item.loops}>
                {(loop) => <text fg={t.muted}>{`· ${show(loop)}`}</text>}
              </For>
            </box>
          </Show>
        </box>
      </box>
    </LineRow>
  );
}

export function FailureRow(props: RowProps<"failure">) {
  const t = useTheme();
  const { show } = useDisplay();
  return (
    <LineRow glyph={{ char: "✗", fg: t.danger }}>
      <text fg={t.danger}>{show(props.item.message)}</text>
      {/* Its own line: wrapped after the message, `[r]` and its action would split. */}
      <Show when={props.item.recovery !== "none"}>
        <text fg={t.accent} wrapMode="none">
          {`[r] ${props.item.recovery}`}
        </text>
      </Show>
    </LineRow>
  );
}

/** The orphan row: a heading, one line per orphan, then the skipped-line count. */
function orphanLines(
  item: ItemOf<"orphans">,
  { show, command }: Pick<Display, "show" | "command">,
): string[] {
  const skipped = plural(item.skipped, "unreadable line");
  if (item.orphans.length === 0) return [`▸ ${skipped} skipped in saved Rig events`];
  const lines = ["▸ saved Rig events with no match in this session's history"];
  for (const o of item.orphans) {
    if (o.kind === "question") {
      lines.push(`question: ${show(o.request.message)} → ${answerLabel(o.action ?? "unanswered")}`);
      continue;
    }
    const option = o.request.options.find((x) => x.optionId === o.optionId);
    const label = !o.answered
      ? "no answer recorded"
      : o.optionId === undefined
        ? "Cancelled"
        : (option?.name ?? o.optionId);
    const title = isShell(o.request)
      ? command(oneLine(o.request.title))
      : show(oneLine(o.request.title));
    lines.push(`permission: ${title} → ${show(label)}`);
  }
  if (item.skipped > 0) lines.push(`${skipped} skipped`);
  return lines;
}

export function OrphansRow(props: RowProps<"orphans">) {
  const t = useTheme();
  const display = useDisplay();
  return (
    <LineRow>
      <box flexDirection="column" paddingLeft={MARK}>
        <For each={orphanLines(props.item, display)}>
          {(line) => (
            <text fg={t.subtle} wrapMode="none" truncate>
              {line}
            </text>
          )}
        </For>
      </box>
    </LineRow>
  );
}
