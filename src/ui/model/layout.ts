/** Column widths and which panel sections are folded; saved as the user changes them. */
import { type Accessor, createSignal, untrack } from "solid-js";
import {
  DEFAULT_LAYOUT,
  type Layout,
  type SectionId,
  TICKER_MIN_WIDTH,
  TRANSCRIPT_MIN_COLUMNS,
} from "../../persist/layout.ts";
import { TICKER_EDGE, TICKER_MIN_COLUMNS } from "../input/ticker.tsx";
import { foldedSections, panelLayout, SECTION_ORDER } from "../panel/nav.ts";

export interface LayoutModel {
  /** The ticker column shows. */
  ticker(): boolean;
  /** The ticker column as drawn: the saved width, kept clear of the thread's minimum. */
  tickerWidth(): number;
  /** Columns the ticker and its edge take from the body; the panel and the thread share the rest. */
  tickerCols(): number;
  setTickerWidth(columns: number): void;
  panelWidth: Accessor<number>;
  /** The panel as drawn, and whether it has collapsed to a strip. */
  panel(): ReturnType<typeof panelLayout>;
  setPanelWidth(columns: number): void;
  collapsed: Accessor<string[]>;
  /** Auto-folded sections the user opened; never saved, so they fold again on restart. */
  opened: Accessor<string[]>;
  folded(): string[];
  toggleSection(id: SectionId): void;
  /** Sections whose folding list shows every row (`▸ n more` was clicked). */
  listsOpen: Accessor<string[]>;
  toggleList(id: SectionId): void;
  /** Per section: the tick a toggle last opened it at, for its unfold. */
  openedAt: Accessor<Partial<Record<SectionId, number>>>;
  save(): void;
}

export function createLayout(opts: {
  saved: { initial: Layout; save(layout: Layout): void } | undefined;
  columns(): number;
  tick(): number;
  /** Sections with nothing to say, which fold until the user opens them. */
  quiet(): readonly SectionId[];
}): LayoutModel {
  const initial = opts.saved?.initial ?? DEFAULT_LAYOUT;
  const [panelWidth, setPanelWidth] = createSignal(initial.panelWidth);
  const [tickerWidth, setTickerWidth] = createSignal(initial.tickerWidth);
  // WAITING ON YOU is blocking, so it never collapses, even from an older saved layout; ids of
  // sections that no longer exist (an older layout's `todo`) are dropped.
  const [collapsed, setCollapsed] = createSignal<string[]>(
    initial.collapsed.filter((id) => id !== "waiting" && (SECTION_ORDER as string[]).includes(id)),
  );
  const [listsOpen, setListsOpen] = createSignal<string[]>([...(initial.expanded ?? [])]);
  const [openedAt, setOpenedAt] = createSignal<Partial<Record<SectionId, number>>>({});
  const [opened, setOpened] = createSignal<string[]>([]);
  const folded = () => foldedSections(collapsed(), opts.quiet(), opened());
  const flipped = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
  const save = () =>
    opts.saved?.save({
      panelWidth: panelWidth(),
      tickerWidth: tickerWidth(),
      collapsed: [...collapsed()],
      ...(listsOpen().length ? { expanded: [...listsOpen()] } : {}),
    });
  const ticker = () => opts.columns() >= TICKER_MIN_COLUMNS;
  const tickerDrawn = () =>
    Math.max(
      TICKER_MIN_WIDTH,
      Math.min(tickerWidth(), opts.columns() - TRANSCRIPT_MIN_COLUMNS - TICKER_EDGE),
    );
  const tickerCols = () => (ticker() ? tickerDrawn() + TICKER_EDGE : 0);
  return {
    ticker,
    tickerWidth: tickerDrawn,
    tickerCols,
    setTickerWidth: (columns) => void setTickerWidth(columns),
    panelWidth,
    panel: () => panelLayout(panelWidth(), opts.columns() - tickerCols()),
    setPanelWidth: (columns) => void setPanelWidth(columns),
    collapsed,
    opened,
    folded,
    toggleSection(id) {
      if (id === "waiting") return;
      if (folded().includes(id)) {
        setOpenedAt((all) => ({ ...all, [id]: untrack(opts.tick) }));
      }
      // An auto-folded section opens for this run only; one also folded by hand leaves the saved set.
      if (opts.quiet().includes(id)) {
        if (!folded().includes(id)) return void setOpened((list) => list.filter((x) => x !== id));
        setOpened((list) => (list.includes(id) ? list : [...list, id]));
        if (!collapsed().includes(id)) return;
        setCollapsed((list) => list.filter((x) => x !== id));
        return save();
      }
      setCollapsed((list) => flipped(list, id));
      save();
    },
    listsOpen,
    toggleList(id) {
      setListsOpen((list) => flipped(list, id));
      save();
    },
    openedAt,
    save,
  };
}
