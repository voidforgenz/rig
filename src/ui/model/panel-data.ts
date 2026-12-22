/** What the side panel shows, bar its cursor and width. */
import type { SyntaxStyle } from "@opentui/core";
import { type Accessor, createMemo } from "solid-js";
import { bootChecks } from "../../detectors/boot-health.ts";
import { type HealthSignal, healthMetrics } from "../../detectors/health.ts";
import type { GitStatus } from "../../git/status.ts";
import type { RunnerState } from "../../runner/runner.ts";
import type { Notes } from "../../state/notes.ts";
import { waitingAcrossTabs } from "../../state/tabs.ts";
import type { Limits } from "../../state/usage.ts";
import type { PanelProps, PanelWaitingRow } from "../panel/props.ts";
import { observerBand } from "../panel/sections/observer.tsx";
import { createSince } from "../transcript/liveness.ts";
import { earlierTurns } from "../transcript/session-log.ts";
import type { ActiveSession } from "./active-session.ts";
import type { Frames } from "./frames.ts";
import type { LayoutModel } from "./layout.ts";
import type { PanelNav } from "./panel-nav.ts";
import type { ProjectScore } from "./score.ts";

export interface PanelSources {
  active: ActiveSession;
  frames: Frames;
  layout: LayoutModel;
  nav: PanelNav;
  score: ProjectScore;
  syntax: SyntaxStyle;
  project: string;
  motion: boolean;
  notes: Accessor<Notes>;
  signals(): HealthSignal[];
  windowFocused(): boolean;
  runner(): RunnerState | undefined;
  /** What the runner is busy with, while it isn't ready. */
  runnerPhase(): string | undefined;
  observerNote: string | undefined;
  limits(): Limits | undefined;
  git(): GitStatus | undefined;
  configWarnings: number;
  configUntrusted: boolean;
}

/** Every tab's blocking requests, for WAITING ON YOU. */
export function waitingRows({ tabs }: ActiveSession): PanelWaitingRow[] {
  const state = tabs.tabs();
  return waitingAcrossTabs(state, tabs.waiting()).map((row) => ({
    tab: `${state.tabs.findIndex((tab) => tab.id === row.tabId) + 1} ${row.tabTitle}`,
    request: row.request,
    here: row.tabId === state.activeId,
  }));
}

export function createPanelData(from: PanelSources): () => PanelProps {
  const { active, layout, nav } = from;
  const { view } = active;
  const { tick, clock } = from.frames;
  const runnerSince = createSince(from.runnerPhase, clock);
  const turns = createMemo(() => earlierTurns(view().transcript()));
  return () => ({
    syntax: from.syntax,
    onTurn: nav.onTurn,
    onTarget: nav.onTarget,
    subagents: view().subagents(),
    context: view().context(),
    waiting: waitingRows(active),
    windowFocused: from.windowFocused(),
    risk: view().risk().flags,
    project: from.project,
    health: {
      metrics: healthMetrics(view().health(), clock()),
      signals: from.signals(),
      boot: bootChecks({
        session: active.start(),
        limits: from.limits(),
        configWarnings: from.configWarnings,
        projectConfigUntrusted: from.configUntrusted,
        branch: from.git()?.branch,
        runner: from.runner(),
        notes: from.notes(),
        now: clock(),
      }),
    },
    observer: view().observer(),
    observerBand: (room, show) =>
      observerBand(view().observer(), clock(), from.runner(), runnerSince(), room, show),
    runner: from.runner(),
    ...(from.observerNote ? { observerNote: from.observerNote } : {}),
    assumptions: view().assumptions().items,
    receipts: nav.receipts(),
    expanded: layout.listsOpen(),
    onExpand: layout.toggleList,
    changes: from.score.changes(),
    turns: turns(),
    notes: from.notes(),
    collapsed: layout.collapsed(),
    opened: layout.opened(),
    onToggle: layout.toggleSection,
    tick: tick(),
    motion: from.motion,
    openedAt: layout.openedAt(),
    now: clock(),
    lastPromptAt: active.lastPromptAt(),
  });
}
