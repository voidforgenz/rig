/** RISK: the rulebook, one row per rule, with its hits and the newest one. */

import { For, Show } from "solid-js";
import type { RiskFlag } from "../../../detectors/risk.ts";
import { clip } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { MARK } from "../../theme/spacing.ts";
import { Bold, Span } from "../../theme/span.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import { panelRowId, riskId } from "../nav.ts";
import { useRowBg } from "../rows.tsx";
import {
  hitAge,
  type RuleRow,
  riskTotals,
  rulebookRows,
  ruleName,
  ruleTone,
  subjectLine,
} from "../rulebook.ts";
import type { PanelSection, SectionProps } from "../section.ts";

/** A cursor row's lead: its marker slot and its glyph's slot; the rule name starts after both. */
const LEAD = MARK + MARK;

/**
 * A rulebook row: marker, glyph, the rule's plain name, then its count and how long
 * ago it last fired at the right; the age goes first when the row is short of room. A rule with
 * hits adds its newest subject on a muted second line; one without is dim with a ✓.
 */
function RuleBookRow(props: {
  inner: number;
  row: RuleRow;
  project: string;
  now: number;
  selected: boolean;
  onClick?(): void;
}) {
  const t = useTheme();
  const { show, command } = useDisplay();
  const { bg, handlers } = useRowBg(() => props.selected);
  const latest = () => props.row.latest;
  /** The hit with its subject masked first; masking keeps widths, so fitting still holds. */
  const masked = (l: RiskFlag): RiskFlag =>
    l.rule === "destructive"
      ? { ...l, subject: command(l.subject), ...(l.part ? { part: command(l.part) } : {}) }
      : { ...l, subject: show(l.subject) };
  const tone = () => t[ruleTone(props.row.rule)];
  const glyph = () => (!latest() ? "✓" : props.row.rule === "destructive" ? "✕" : "▲");
  const count = () => String(props.row.count);
  const age = () => {
    const l = latest();
    return l ? hitAge(props.now - l.at) : "";
  };
  const name = () => show(ruleName(props.row.rule, props.project));
  /** Marker and glyph take LEAD cells; the name keeps a cell before the right-hand side. */
  const right = () => {
    if (!latest()) return "";
    const full = `${count()}  ${age()}`;
    return LEAD + Bun.stringWidth(name()) + 1 + full.length <= props.inner ? full : count();
  };
  const shownName = () =>
    clip(name(), Math.max(1, props.inner - LEAD - (right() ? right().length + 1 : 0)));
  const gap = () => Math.max(1, props.inner - LEAD - Bun.stringWidth(shownName()) - right().length);
  return (
    <box
      id={panelRowId(riskId(props.row.rule))}
      flexDirection="column"
      onMouseDown={() => props.onClick?.()}
      {...handlers}
    >
      <text wrapMode="none">
        <Span fg={t.accent} bg={bg()}>
          {props.selected ? "› " : "  "}
        </Span>
        <Span fg={latest() ? tone() : t.subtle} bg={bg()}>
          {`${glyph()} `}
        </Span>
        <Show
          when={latest()}
          fallback={
            <Span fg={t.subtle} bg={bg()}>
              {shownName()}
            </Span>
          }
        >
          <Bold fg={tone()} bg={bg()}>
            {shownName()}
          </Bold>
          <Span bg={bg()}>{" ".repeat(gap())}</Span>
          <Bold fg={tone()} bg={bg()}>
            {count()}
          </Bold>
          <Show when={right() !== count()}>
            <Span fg={t.muted} bg={bg()}>{`  ${age()}`}</Span>
          </Show>
        </Show>
      </text>
      <Show when={latest()}>
        {(l: () => RiskFlag) => (
          <box paddingLeft={LEAD}>
            <text wrapMode="none" fg={t.muted}>
              {subjectLine(masked(l()), props.inner - LEAD)}
            </text>
          </box>
        )}
      </Show>
    </box>
  );
}

function Body(props: SectionProps) {
  return (
    <For each={rulebookRows(props.panel.risk)}>
      {(row) => (
        <RuleBookRow
          inner={props.inner + MARK}
          row={row}
          project={props.panel.project}
          now={props.panel.now}
          selected={props.panel.selected === riskId(row.rule)}
          onClick={() => (row.latest ? props.panel.onTarget?.(riskId(row.rule)) : undefined)}
        />
      )}
    </For>
  );
}

export const riskSection: PanelSection = {
  name: "risk",
  owner: "rig",
  quiet: (panel) => panel.risk.length === 0,
  tone: (panel) => {
    if (riskTotals(panel.risk).deletes > 0) return "danger";
    return panel.risk.length > 0 ? "warn" : "ok";
  },
  keys(panel, { t }) {
    const { deletes, warnings } = riskTotals(panel.risk);
    if (deletes + warnings === 0) return [{ text: "clean", fg: t.ok }];
    const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
    return [
      ...(deletes ? [{ text: plural(deletes, "delete"), fg: t.danger, bold: true }] : []),
      ...(warnings
        ? [{ text: `${deletes ? "  " : ""}${plural(warnings, "warning")}`, fg: t.warn }]
        : []),
    ];
  },
  Body,
};
