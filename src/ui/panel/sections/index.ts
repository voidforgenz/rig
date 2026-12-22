/** The panel's sections by id. `persist/layout.ts` has the ids, in drawing order. */
import type { SectionId } from "../../../persist/layout.ts";
import { SECTION_ORDER } from "../nav.ts";
import type { PanelProps } from "../props.ts";
import type { PanelSection } from "../section.ts";
import { agentsSection } from "./agents.tsx";
import { assumptionsSection } from "./assumptions.tsx";
import { changesSection } from "./changes.tsx";
import { earlierSection } from "./earlier.tsx";
import { healthSection } from "./health.tsx";
import { notesSection } from "./notes.tsx";
import { observerSection } from "./observer.tsx";
import { riskSection } from "./risk.tsx";
import { waitingSection } from "./waiting.tsx";

export const SECTIONS: Record<SectionId, PanelSection> = {
  waiting: waitingSection,
  health: healthSection,
  changes: changesSection,
  earlier: earlierSection,
  risk: riskSection,
  agents: agentsSection,
  assumptions: assumptionsSection,
  observer: observerSection,
  notes: notesSection,
};

/** Sections with nothing to say (empty or all-clear): they fold to their title row on their own. */
export function autoFoldedSections(panel: PanelProps): SectionId[] {
  return SECTION_ORDER.filter((id) => SECTIONS[id].quiet(panel));
}
