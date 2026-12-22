/** What the panel shows and folds, and the stops its cursor walks. */
import type { HealthSignal } from "../../detectors/health.ts";
import type { RiskFlag } from "../../detectors/risk.ts";
import {
  PANEL_MIN_WIDTH,
  SECTION_IDS,
  type SectionId,
  TRANSCRIPT_MIN_COLUMNS,
} from "../../persist/layout.ts";
import type { AssumptionEntry } from "../../state/assumptions.ts";
import { rulebookRows } from "./rulebook.ts";

export const SECTION_ORDER: SectionId[] = [...SECTION_IDS];

/** The sections the panel draws, in `SECTION_ORDER`: WAITING only when something is waiting. */
export function shownSections(waiting: boolean): SectionId[] {
  return SECTION_ORDER.filter((id) => id !== "waiting" || waiting);
}

/**
 * The panel's drawn width: the saved width, less whatever the transcript needs to keep its
 * minimum. Under the minimum panel width it collapses to a strip; the overlay then
 * opens at the saved width, clamped to the terminal.
 */
export function panelLayout(
  saved: number,
  columns: number,
): { width: number; narrow: boolean; overlayWidth: number } {
  const width = Math.min(saved, columns - TRANSCRIPT_MIN_COLUMNS);
  return {
    width,
    narrow: width < PANEL_MIN_WIDTH,
    overlayWidth: Math.min(saved, columns),
  };
}

/** What the panel folds: the hand-collapsed sections, plus the auto-folded ones not opened. */
export function foldedSections(
  hand: readonly string[],
  auto: readonly string[],
  opened: readonly string[],
): string[] {
  return [...hand, ...auto.filter((id) => !hand.includes(id) && !opened.includes(id))];
}

/** Assumptions shown while the list is folded, newest first; `▸ n more` opens the rest. */
export const ASSUMPTION_ROWS = 2;

/**
 * A panel row Enter can jump from: a risk flag, a health signal tied to a tool call, or an
 * assumption. `anchor` is a toolCallId or an agent message id in `sessionId`.
 */
export interface PanelTarget {
  id: string;
  sessionId: string;
  anchor: string;
  section: SectionId;
}

/** One stop for the focused panel's cursor: a section's title band, a target row or a fold row. */
export type NavEntry =
  | { kind: "title"; section: SectionId; id: string }
  | { kind: "row"; target: PanelTarget; id: string }
  | { kind: "fold"; section: SectionId; id: string };

export const titleId = (section: SectionId) => `title:${section}`;

/** The nav and row id of a section's `▸ n more` / `▾ show fewer` row. */
export const foldId = (section: SectionId) => `fold:${section}`;

export const riskId = (rule: RiskFlag["rule"]) => `risk:${rule}`;

export const assumptionId = (a: AssumptionEntry) => `assumption:${a.id}`;

export function signalId(s: HealthSignal): string {
  return `health:${s.kind}:${s.toolCallId ?? ""}`;
}

export const panelRowId = (id: string) => `panel:${id}`;

/** Each shown section's title, then its targets and fold row unless the section is collapsed. */
export function panelNav(
  shown: SectionId[],
  collapsed: readonly string[],
  targets: PanelTarget[],
  folds: { section: SectionId; id: string }[] = [],
): NavEntry[] {
  return shown.flatMap((section): NavEntry[] => [
    { kind: "title", section, id: titleId(section) },
    ...(collapsed.includes(section)
      ? []
      : [
          ...targets
            .filter((target) => target.section === section)
            .map((target) => ({ kind: "row" as const, target, id: target.id })),
          ...folds
            .filter((fold) => fold.section === section)
            .map((fold) => ({ kind: "fold" as const, ...fold })),
        ]),
  ]);
}

/** Navigation order, as the panel shows them: rules with hits, assumptions, anchored health signals. */
export function panelTargets(
  flags: RiskFlag[],
  signals: HealthSignal[],
  assumptions: AssumptionEntry[] = [],
  /** The assumptions list is open: every assumption is a stop, not only the folded few. */
  open = false,
): PanelTarget[] {
  const anchored = signals.flatMap((s) =>
    s.sessionId !== undefined && s.toolCallId !== undefined
      ? [
          {
            id: signalId(s),
            sessionId: s.sessionId,
            anchor: s.toolCallId,
            section: "health" as const,
          },
        ]
      : [],
  );
  const cited = (open ? assumptions : assumptions.slice(0, ASSUMPTION_ROWS)).flatMap((a) => {
    const anchor = a.cites[0];
    return anchor === undefined
      ? []
      : [{ id: assumptionId(a), sessionId: a.sessionId, anchor, section: "assumptions" as const }];
  });
  return [
    ...rulebookRows(flags).flatMap((row) =>
      row.latest
        ? [
            {
              id: riskId(row.rule),
              sessionId: row.latest.sessionId,
              anchor: row.latest.toolCallId,
              section: "risk" as const,
            },
          ]
        : [],
    ),
    ...cited,
    ...anchored,
  ];
}
