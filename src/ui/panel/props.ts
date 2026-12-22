/** Everything the panel draws from, built by `model/panel-data.ts`. */
import type { SyntaxStyle } from "@opentui/core";
import type { BootCheck } from "../../detectors/boot-health.ts";
import type { HealthMetrics, HealthSignal } from "../../detectors/health.ts";
import type { RiskFlag } from "../../detectors/risk.ts";
import type { SectionId } from "../../persist/layout.ts";
import type { RunnerState } from "../../runner/runner.ts";
import type { AssumptionEntry } from "../../state/assumptions.ts";
import type { ContextState } from "../../state/context.ts";
import type { Notes } from "../../state/notes.ts";
import type { ObserverState } from "../../state/observer.ts";
import type { SubagentsState } from "../../state/subagents.ts";
import type { WaitingRequest } from "../../state/waiting.ts";
import type { earlierTurns, fileChanges } from "../transcript/session-log.ts";
import type { Receipt } from "./receipts.ts";

export interface PanelWaitingRow {
  /** `2 claude`: the tab's number and name. */
  tab: string;
  request: WaitingRequest;
  /** In the active tab, so it is the one the docked window shows. */
  here: boolean;
}

export interface PanelProps {
  subagents: SubagentsState;
  context: ContextState;
  /** Every tab's blocking requests, oldest first. */
  waiting: PanelWaitingRow[];
  windowFocused: boolean;
  /** Oldest first, as the detector keeps them. */
  risk: RiskFlag[];
  /** The cwd's folder name, for the `Writes outside <project>/` rule. */
  project: string;
  /** `boot`: Rig's own checks, shown until the first turn gives `metrics`. */
  health: { metrics: HealthMetrics | undefined; signals: HealthSignal[]; boot: BootCheck[] };
  observer: ObserverState;
  /** The observer's key text (model and age, or the runner's phase), fitted to the cells it is given. */
  observerBand: (room: number, show?: (text: string) => string) => string;
  /** The local runner's state; none, with no overview, reads as the observer being off. */
  runner?: RunnerState | undefined;
  /** Why the observer is off, shown word-wrapped in place of "observer off". */
  observerNote?: string;
  /** Newest first. */
  assumptions: AssumptionEntry[];
  /** Each assumption's quote and source, by `AssumptionEntry.id`. */
  receipts?: Record<string, Receipt>;
  /** Sections whose folding list is open (`FOLDING_SECTIONS`). */
  expanded?: readonly string[];
  /** A click on a `▸ n more` / `▾ show fewer` row. */
  onExpand?(id: SectionId): void;
  /** Lines changed per file, as `fileChanges` gives them. */
  changes: ReturnType<typeof fileChanges>;
  /** The prompts sent so far, as `earlierTurns` gives them. */
  turns: ReturnType<typeof earlierTurns>;
  /** The project notes. */
  notes: Notes;
  /** Section ids the user has collapsed to their title band. */
  collapsed: readonly string[];
  /** Auto-folded section ids the user opened this run; never saved. */
  opened?: readonly string[];
  /** The cursor's entry id (a target id or `title:<section>`), while the panel has focus. */
  selected?: string;
  tick: number;
  /** Theme motion: running agents' lanes sweep and their summaries shimmer. */
  motion?: boolean;
  /** The tick a section was opened by toggle at; it unfolds over 8 frames from there. */
  openedAt?: Partial<Record<SectionId, number>>;
  now: number;
  /** When the tab's main session was last prompted; a failed subagent's row goes after it. */
  lastPromptAt?: number;
  /** A click on a flag, signal or assumption row: its target id. */
  onTarget?(id: string): void;
  /** A click on an earlier prompt: its transcript row key. */
  onTurn?(key: string): void;
  /** Colours for the notes' markdown. */
  syntax: SyntaxStyle;
  /** A click on a title band, or Enter on a focused one. */
  onToggle?(id: SectionId): void;
}
