/** The panel's cursor, its keys, and jumps from a flag or assumption to its transcript row. */
import type { KeyEvent, ScrollBoxRenderable } from "@opentui/core";
import { type Accessor, createMemo, createSignal } from "solid-js";
import type { HealthSignal } from "../../detectors/health.ts";
import { clampWidth, PANEL_WIDTH_STEP } from "../../persist/layout.ts";
import { groupTools } from "../../state/tool-groups.ts";
import type { TranscriptState } from "../../state/transcript.ts";
import {
  ASSUMPTION_ROWS,
  foldId,
  type PanelTarget,
  panelNav,
  panelTargets,
  shownSections,
} from "../panel/nav.ts";
import { type Cited, citedIn, receiptOf } from "../panel/receipts.ts";
import { groupRowKey, rowId } from "../transcript/row-ids.ts";
import type { ActiveSession } from "./active-session.ts";
import type { FocusModel } from "./docked.ts";
import type { LayoutModel } from "./layout.ts";

export interface PanelNav {
  /** The cursor's entry id while the panel has focus. */
  selected(): string | undefined;
  /** Each assumption's quote, from the main transcript or a subagent's. */
  receipts: Accessor<Record<string, ReturnType<typeof receiptOf>>>;
  /** The overlay is open, on a terminal too narrow for the panel. */
  overlay: Accessor<boolean>;
  /** Ctrl+P: focuses the panel (opening the overlay when narrow); again leaves. */
  toggle(): void;
  leave(to?: "input" | "window"): void;
  onKey(key: KeyEvent): void;
  /** A click on a flag, signal or assumption row. */
  onTarget(id: string): void;
  /** A click on an earlier prompt: its transcript row key. */
  onTurn(key: string): void;
}

/** The row key for a toolCallId or agent message id in a transcript, if it has one. */
function rowKeyOf(tr: TranscriptState, anchor: string): string | undefined {
  if (tr.index[`tool:${anchor}`] !== undefined) return `tool:${anchor}`;
  return tr.items.find((i) => "messageId" in i && i.messageId === anchor)?.key;
}

export function createPanelNav(opts: {
  active: ActiveSession;
  layout: LayoutModel;
  focus: FocusModel;
  signals(): HealthSignal[];
  /** Something is waiting in any tab, so WAITING ON YOU shows. */
  waiting(): boolean;
  /** A window or request is docked. */
  windowShown(): boolean;
  transcriptBox(): ScrollBoxRenderable | undefined;
  /** The transcript's opened rows. */
  rows: { isOpen(key: string): boolean; toggle(key: string): void };
  peek(sessionId: string): void;
}): PanelNav {
  const { layout } = opts;
  const { focus, setFocus } = opts.focus;
  const { view } = opts.active;
  const [cursor, setCursor] = createSignal<string>();
  const [overlay, setOverlay] = createSignal(false);
  const targets = createMemo(() =>
    panelTargets(
      view().risk().flags,
      opts.signals(),
      view().assumptions().items,
      layout.listsOpen().includes("assumptions"),
    ),
  );
  /** The fold rows the panel draws: a list longer than its folded rows. */
  const folds = () =>
    view().assumptions().items.length > ASSUMPTION_ROWS
      ? [{ section: "assumptions" as const, id: foldId("assumptions") }]
      : [];
  const receipts = createMemo(() => {
    const tr = view().transcript();
    const agents = view().subagents();
    const find = (id: string) =>
      citedIn(tr, id) ??
      agents.order
        .map((sid) => agents.byId[sid])
        .reduce<Cited | undefined>(
          (hit, e) => hit ?? (e ? citedIn(e.transcript, id) : undefined),
          undefined,
        );
    return Object.fromEntries(
      view()
        .assumptions()
        .items.map((a) => [a.id, receiptOf(a, find)]),
    );
  });
  /** Title bands and the rows of expanded sections, in the panel's order. */
  const nav = () => panelNav(shownSections(opts.waiting()), layout.folded(), targets(), folds());
  const index = () =>
    Math.max(
      0,
      nav().findIndex((x) => x.id === cursor()),
    );
  /** Where focus was before Ctrl+P, so leaving the panel goes back there (e.g. a question). */
  let before: "input" | "window" = "input";
  const enter = () => {
    setCursor(nav()[0]?.id);
    const current = focus();
    if (current !== "panel") before = current === "window" ? "window" : "input";
    setFocus("panel");
  };
  const leave = (to: "input" | "window" = before) => {
    setFocus(to === "window" && opts.windowShown() ? "window" : "input");
    if (layout.panel().narrow) setOverlay(false);
  };
  /**
   * A main-session row (tool call or agent message) scrolls into view; a subagent's opens its
   * peek, as does a subagent id itself (an observer citation).
   */
  const jumpTo = (target: PanelTarget) => {
    const tr = view().transcript();
    const key = rowKeyOf(tr, target.anchor);
    if (key !== undefined) {
      // A tool inside a folded group would scroll to nothing: unfold its group first.
      const group = groupTools(tr).groupOf[key];
      if (group !== undefined && !opts.rows.isOpen(groupRowKey(group))) {
        opts.rows.toggle(groupRowKey(group));
      }
      opts.transcriptBox()?.scrollChildIntoView(rowId(key), { align: "start" });
      return;
    }
    const agents = view().subagents();
    const child =
      agents.byId[target.anchor] ??
      (target.sessionId !== tr.sessionId ? agents.byId[target.sessionId] : undefined) ??
      agents.order
        .map((id) => agents.byId[id])
        .find((e) => e && rowKeyOf(e.transcript, target.anchor) !== undefined);
    if (child) opts.peek(child.sessionId);
  };
  return {
    selected: () => (focus() === "panel" ? nav()[index()]?.id : undefined),
    receipts,
    overlay,
    toggle() {
      if (focus() === "panel") return leave();
      if (layout.panel().narrow) {
        const open = !overlay();
        setOverlay(open);
        if (open) enter();
      } else enter();
    },
    leave,
    onKey(key) {
      const list = nav();
      if (key.name === "up" || key.name === "down") {
        const step = key.name === "up" ? -1 : 1;
        const next = list[(index() + step + list.length) % list.length];
        if (next) setCursor(next.id);
      } else if (key.name === "return") {
        const entry = list[index()];
        if (entry?.kind === "title") return layout.toggleSection(entry.section);
        if (entry?.kind === "fold") return layout.toggleList(entry.section);
        if (entry?.kind !== "row") return;
        leave();
        jumpTo(entry.target);
      } else if (key.name === "[" || key.name === "]") {
        const step = key.name === "[" ? -PANEL_WIDTH_STEP : PANEL_WIDTH_STEP;
        layout.setPanelWidth(clampWidth(layout.panelWidth() + step));
        layout.save();
      }
    },
    onTarget(id) {
      const target = targets().find((x) => x.id === id);
      if (focus() === "panel") leave();
      if (target) jumpTo(target);
    },
    onTurn(key) {
      if (focus() === "panel") leave();
      opts.transcriptBox()?.scrollChildIntoView(rowId(key), { align: "start" });
    },
  };
}
