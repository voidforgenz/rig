/**
 * The panel's layout (Ledger): its width, the ticker's width and which sections are collapsed, at `~/.rig/layout.json`.
 * A missing or unreadable file is the defaults; layout is never worth failing over.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";

export interface Layout {
  panelWidth: number;
  /** The ticker column's width, dragged by its right edge. */
  tickerWidth: number;
  /** Ids of the collapsed panel sections. */
  collapsed: string[];
  /** Ids of the sections whose list shows every row, not the first few; absent when none. */
  expanded?: string[];
}

export const PANEL_DEFAULT_WIDTH = 58;
export const PANEL_MIN_WIDTH = 38;
export const PANEL_MAX_WIDTH = 72;
export const PANEL_WIDTH_STEP = 4;
export const TICKER_DEFAULT_WIDTH = 26;
export const TICKER_MIN_WIDTH = 22;
export const TICKER_MAX_WIDTH = 48;
/** The transcript keeps at least this many columns; the panel gives way first. */
export const TRANSCRIPT_MIN_COLUMNS = 72;

/**
 * Every panel section, in drawing order: the one list that defines `SectionId` and
 * `SECTION_ORDER` (ui/panel/nav.ts), and the ids `readLayout` accepts as collapsed.
 */
export const SECTION_IDS = [
  "waiting",
  "health",
  "changes",
  "earlier",
  "risk",
  "agents",
  "assumptions",
  "observer",
  "notes",
] as const;
export type SectionId = (typeof SECTION_IDS)[number];

/** The sections with a list that folds after a few rows (`▸ n more`). */
export const FOLDING_SECTIONS: readonly string[] = ["assumptions"];

export const DEFAULT_COLLAPSED = ["earlier", "assumptions", "notes"];
export const DEFAULT_LAYOUT: Layout = {
  panelWidth: PANEL_DEFAULT_WIDTH,
  tickerWidth: TICKER_DEFAULT_WIDTH,
  collapsed: DEFAULT_COLLAPSED,
};

const schema = z.object({
  panelWidth: z.number(),
  // A missing or invalid ticker width is the default, never a reason to drop the whole file.
  tickerWidth: z.number().catch(TICKER_DEFAULT_WIDTH),
  collapsed: z.array(z.string()),
  // Like tickerWidth: a bad value is none open, never a reason to drop the file.
  expanded: z.array(z.string()).optional().catch(undefined),
});

export function layoutPath(home: string): string {
  return join(home, "layout.json");
}

export function clampWidth(n: number): number {
  return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(n)));
}

export function clampTickerWidth(n: number): number {
  return Math.min(TICKER_MAX_WIDTH, Math.max(TICKER_MIN_WIDTH, Math.round(n)));
}

/** Never throws: anything unreadable gives the defaults. */
export function readLayout(path: string): Layout {
  try {
    const parsed = schema.safeParse(JSON.parse(readFileSync(path, "utf8")));
    if (!parsed.success) return { ...DEFAULT_LAYOUT, collapsed: [...DEFAULT_COLLAPSED] };
    const known: readonly string[] = SECTION_IDS;
    const expanded = (parsed.data.expanded ?? []).filter((id) => FOLDING_SECTIONS.includes(id));
    return {
      panelWidth: clampWidth(parsed.data.panelWidth),
      tickerWidth: clampTickerWidth(parsed.data.tickerWidth),
      collapsed: parsed.data.collapsed.filter((id) => known.includes(id)),
      ...(expanded.length ? { expanded } : {}),
    };
  } catch {
    return { ...DEFAULT_LAYOUT, collapsed: [...DEFAULT_COLLAPSED] };
  }
}

/** Writes a temp file and renames it over the layout, so no reader sees half a file. */
export function writeLayout(path: string, layout: Layout): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(layout, null, 2)}\n`);
  renameSync(temp, path);
}
