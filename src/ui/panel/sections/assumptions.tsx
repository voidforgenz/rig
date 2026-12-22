/** ASSUMPTIONS: what Claude took as true without being told, each with where it came from. */

import { For, Show } from "solid-js";
import type { AssumptionEntry } from "../../../state/assumptions.ts";
import { clip } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { MARK } from "../../theme/spacing.ts";
import { Bold, Span } from "../../theme/span.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import { ASSUMPTION_ROWS, assumptionId, foldId, panelRowId } from "../nav.ts";
import { type Receipt, sourceLabel } from "../receipts.ts";
import { FoldRow, useRowBg } from "../rows.tsx";
import { hitAge } from "../rulebook.ts";
import type { PanelSection, SectionProps } from "../section.ts";

/** Rows an observer quote may wrap over. */
const QUOTE_ROWS = 2;

/**
 * An assumption as a receipt: the claim in bold, then where it came from. Claude's own
 * line carries a `claude` bar and needs no quote; an observer guess quotes its cited message or tool
 * call under a `claude` bar. A muted line says who and how long ago.
 */
function ReceiptRow(props: {
  inner: number;
  entry: AssumptionEntry;
  receipt?: Receipt | undefined;
  now: number;
  selected: boolean;
  last: boolean;
  onClick?(): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const { bg, handlers } = useRowBg(() => props.selected);
  const self = () => props.entry.source === "agent";
  const receipt = (): Receipt => props.receipt ?? { from: self() ? "self" : "unknown" };
  /** Who and when; a short row clips the label, never the age. */
  const source = () => {
    const age = ` · ${hitAge(props.now - props.entry.at)}`;
    return `${clip(sourceLabel(receipt().from), Math.max(1, props.inner - 2 - age.length))}${age}`;
  };
  const claim = () => (
    <text wrapMode="word">
      <Bold fg={t.fg} bg={bg()}>
        {show(props.entry.text)}
      </Bold>
    </text>
  );
  return (
    <box
      id={panelRowId(assumptionId(props.entry))}
      flexDirection="row"
      marginBottom={props.last ? 0 : 1}
      onMouseDown={() => props.onClick?.()}
      {...handlers}
    >
      <text wrapMode="none" flexShrink={0}>
        <Span fg={t.accent} bg={bg()}>
          {props.selected ? "› " : "  "}
        </Span>
      </text>
      <box flexDirection="column" flexGrow={1} flexShrink={1} flexBasis={0}>
        <Show when={self()} fallback={claim()}>
          <box border={["left"]} borderColor={t.claude} paddingLeft={1}>
            {claim()}
          </box>
        </Show>
        <Show when={receipt().quote}>
          {(quote: () => string) => (
            <box
              border={["left"]}
              borderColor={t.claude}
              paddingLeft={1}
              maxHeight={QUOTE_ROWS}
              overflow="hidden"
            >
              <text wrapMode="word" fg={t.muted}>
                {show(quote())}
              </text>
            </box>
          )}
        </Show>
        <text wrapMode="none" fg={t.subtle}>
          {source()}
        </text>
      </box>
    </box>
  );
}

function Body(props: SectionProps) {
  const open = () => props.panel.expanded?.includes("assumptions") ?? false;
  const shown = () =>
    open() ? props.panel.assumptions : props.panel.assumptions.slice(0, ASSUMPTION_ROWS);
  return (
    <>
      <For each={shown()}>
        {(a: AssumptionEntry, i) => (
          <ReceiptRow
            inner={props.inner + MARK}
            entry={a}
            receipt={props.panel.receipts?.[a.id]}
            now={props.panel.now}
            last={i() === shown().length - 1}
            selected={props.panel.selected === assumptionId(a)}
            onClick={() => props.panel.onTarget?.(assumptionId(a))}
          />
        )}
      </For>
      <Show when={props.panel.assumptions.length > ASSUMPTION_ROWS}>
        <FoldRow
          id={foldId("assumptions")}
          text={
            open() ? "▾ show fewer" : `▸ ${props.panel.assumptions.length - ASSUMPTION_ROWS} more`
          }
          selected={props.panel.selected === foldId("assumptions")}
          onClick={() => props.panel.onExpand?.("assumptions")}
        />
      </Show>
    </>
  );
}

export const assumptionsSection: PanelSection = {
  name: "assumptions",
  owner: "claude",
  empty: "unconfirmed assumptions queue here",
  quiet: (panel) => panel.assumptions.length === 0,
  keys: ({ assumptions }) =>
    assumptions.length ? [{ text: `${assumptions.length} open` }] : undefined,
  Body,
};
