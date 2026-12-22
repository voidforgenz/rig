/** The input's footer line: what the keys do right now. */

import type { UpdateOffer } from "../../update/updater.ts";
import { FOOTER_CHROME, fitHint, type HintPart, INPUT_SURROUND } from "../input/input-block.tsx";
import { activityWidth } from "../transcript/activity.tsx";
import type { ActiveSession } from "./active-session.ts";
import type { Prompt } from "./prompt.ts";
import type { Tray } from "./tray.ts";

// Shift+Enter needs a terminal that reports it (tmux: extended-keys on); Ctrl+J always works.
const KEY_HINTS: HintPart[] = [
  { text: "esc cancel", drop: 4 },
  { text: "shift+enter newline", drop: 1 },
  { text: "tab switch", drop: 2 },
];
/** What can follow Ctrl+X. */
const CHORD_HINTS: HintPart[] = [
  { text: "ctrl+s send now", drop: 3 },
  { text: "ctrl+r redacted mode", drop: 2 },
  { text: "esc cancel", drop: 1 },
];
const YOUR_MOVE_HINT: HintPart = { text: "ctrl+y your move", drop: 5 };

export function createHint(opts: {
  active: ActiveSession;
  prompt: Prompt;
  tray: Tray;
  /** The running turn's activity, drawn on the same line. */
  activity(): Parameters<typeof activityWidth>[0] | undefined;
  /** The thread column's width. */
  columns(): number;
  /** Ctrl+C was pressed once. */
  quitting(): boolean;
  /** Ctrl+X was pressed, and a second key is due. */
  chord(): boolean;
  /** Rig's own source changed since launch. */
  updated(): boolean;
  /** A newer Rig, downloaded or not. */
  offer(): UpdateOffer | undefined;
}): () => string {
  const { active, prompt, tray } = opts;
  /**
   * Cells the footer's key hints can take: the thread column, less the sunken surround on each
   * side, the footer's chrome, the activity and the model + mode.
   */
  const hintRoom = () => {
    const after = (text: string | undefined) => (text ? text.length + 3 : 0);
    const model = active.model();
    const right =
      (model?.length ?? 0) + (model ? after(active.effort()) : 0) + after(active.mode());
    const live = opts.activity();
    const left = live ? activityWidth(live) + 2 : 0;
    return opts.columns() - 2 * INPUT_SURROUND.x - FOOTER_CHROME - right - left;
  };
  return () => {
    if (opts.quitting()) return "ctrl+c again to quit";
    if (opts.chord()) return fitHint(CHORD_HINTS, hintRoom());
    if (prompt.popup.open()) {
      return `↑↓ choose · tab complete · enter ${prompt.popup.sends() ? "send" : "complete"}`;
    }
    if (opts.updated()) return "Rig updated · /reload to apply";
    const offer = opts.offer();
    const parts = [
      ...(offer
        ? [{ text: `Rig ${offer.version} is ${offer.ready ? "ready" : "out"} · /update`, drop: 6 }]
        : []),
      ...(tray.hidden() ? [YOUR_MOVE_HINT] : []),
      ...KEY_HINTS,
    ];
    return fitHint(parts, hintRoom());
  };
}
