/** The YOUR MOVE tray: the steps Claude's settled reply leaves for the user. */
import { type Accessor, createMemo, createSignal } from "solid-js";
import { firstCommand, trayOf } from "../../state/your-move.ts";
import type { ActiveSession } from "./active-session.ts";

export interface Tray {
  /** The steps shown; none while hidden. */
  shown(): { key: string; steps: string[] } | undefined;
  /** The shown reply's key. */
  shownKey: Accessor<string | undefined>;
  /** The active tab has a tray the user hid. */
  hidden(): boolean;
  /** The reply the transcript shows without its block: the tray's, or the one streaming now. */
  liftedKey(): string | undefined;
  cursor: Accessor<number>;
  setCursor(at: number): void;
  hide(): void;
  unhide(): void;
  /** Copies a step's first command, if it has one. */
  copy(step: number): void;
}

export function createTray(active: ActiveSession, copyText: (text: string) => void): Tray {
  /** The lit step while the tray has focus. */
  const [cursor, setCursor] = createSignal(0);
  /** Per tab: the reply whose tray the user hid (esc, or by sending the next prompt). */
  const [hiddenKeys, setHiddenKeys] = createSignal<ReadonlyMap<string, string>>(new Map());
  /** The active tab's settled reply with a "Your move" block, shown or hidden. */
  const settled = createMemo(() => trayOf(active.view().transcript(), active.busy()));
  const isHidden = (key: string) => hiddenKeys().get(active.tabId()) === key;
  const shown = () => {
    const tray = settled();
    return tray && !isHidden(tray.key) ? tray : undefined;
  };
  return {
    shown,
    shownKey: createMemo(() => shown()?.key),
    hidden() {
      const tray = settled();
      return tray !== undefined && isHidden(tray.key);
    },
    liftedKey() {
      if (!active.busy()) return settled()?.key;
      const last = active
        .view()
        .transcript()
        .items.findLast((item) => item.kind === "user" || item.kind === "agent");
      return last?.kind === "agent" ? last.key : undefined;
    },
    cursor,
    setCursor: (at) => void setCursor(at),
    hide() {
      const tray = settled();
      const id = active.tabId();
      if (tray) setHiddenKeys((all) => new Map(all).set(id, tray.key));
    },
    unhide() {
      const id = active.tabId();
      setHiddenKeys((all) => {
        const next = new Map(all);
        next.delete(id);
        return next;
      });
    },
    copy(step) {
      const command = firstCommand(shown()?.steps[step] ?? "");
      if (command !== undefined) copyText(command);
    },
  };
}
