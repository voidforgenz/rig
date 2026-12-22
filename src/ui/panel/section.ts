/** What a panel section is. Each has one file in `sections/`; `sections/index.ts` lists them. */
import type { JSX } from "solid-js";
import type { Theme } from "../theme/theme.ts";
import type { PanelProps } from "./props.ts";

export type Tone = "ok" | "accent" | "warn" | "danger" | "muted";

/** A run of the band's key; `fg` defaults to muted. */
export type Segment = { text: string; fg?: string; bold?: boolean };

export interface SectionProps {
  panel: PanelProps;
  /** Cells for text that starts at `TEXT`; a row with its own marker slot has `MARK` more. */
  inner: number;
}

/** What a band's key is drawn with. */
export interface KeyLook {
  t: Theme;
  /** Masks text in redacted mode. */
  show(text: string): string;
  inner: number;
}

export interface PanelSection {
  name: string;
  /** Who it speaks for: its name takes that colour (you pink, claude green, rig white). */
  owner: "you" | "claude" | "rig";
  /** The caption the panel shows in place of `Body` while quiet, 34 cells at most. */
  empty?: string;
  /** It has nothing to say, so it folds to its title row on its own. */
  quiet(panel: PanelProps): boolean;
  /** What it says about the session right now; warn and danger colour the title row. */
  tone?(panel: PanelProps): Tone;
  /** The title row's right end: the section at a glance. */
  keys(panel: PanelProps, look: KeyLook): Segment[] | undefined;
  Body(props: SectionProps): JSX.Element;
}
