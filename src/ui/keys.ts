/**
 * The keyboard. Shortcuts come first, in list order: the first that matches takes the key, so the
 * order is behaviour. A key no shortcut takes goes to whatever has focus. docs/guide.md lists the
 * keys for users.
 */
import { decodePasteBytes, type KeyEvent, type PasteEvent } from "@opentui/core";
import type { Accessor } from "solid-js";
import type { Attachments } from "./model/attachments.ts";
import type { Chord } from "./model/chord.ts";
import type { Focus, FocusModel } from "./model/docked.ts";
import { listKeys } from "./model/list-keys.ts";
import type { PanelNav } from "./model/panel-nav.ts";
import type { Peeking } from "./model/peeking.ts";
import type { Prompt } from "./model/prompt.ts";
import type { QuestionModel } from "./model/question.ts";
import type { Tray } from "./model/tray.ts";
import type { Unread } from "./model/unread.ts";
import type { Shell } from "./shell.ts";
import { cycleMode, modelWindow } from "./windows/choices.tsx";
import { handoffWindow } from "./windows/handoff.tsx";
import type { RequestDock } from "./windows/request.tsx";
import { sessionsWindow } from "./windows/sessions.tsx";

/** Everything a key can reach. */
export interface Keyboard {
  shell: Shell;
  focus: FocusModel;
  attachments: Attachments;
  panel: PanelNav;
  peeking: Peeking;
  prompt: Prompt;
  question: QuestionModel;
  request: RequestDock;
  tray: Tray;
  chord: Chord;
  unread: Unread;
  /** A window or a request is docked. */
  windowShown(): boolean;
  /** The terminal is below Rig's minimum, so only ctrl+c works. */
  tooSmall(): boolean;
  /** Ctrl+C: the first press arms, the second quits. */
  pressCtrlC(): void;
  /** Every tool row in the thread open, or none. */
  expanded: Accessor<boolean>;
  setExpanded(open: boolean): void;
  /** Marks the active tab as just used; a returning user gets the recap first. */
  touch(): void;
}

interface Shortcut {
  on(key: KeyEvent): boolean;
  /** Left out: it always applies. */
  when?(k: Keyboard): boolean;
  run(k: Keyboard, key: KeyEvent): void;
}

/** Typed text, emoji included: no control characters (so no escape sequences). */
const PRINTABLE = /^\P{Cc}+$/u;

const ctrl = (name: string) => (key: KeyEvent) => key.ctrl && key.name === name;
const isUpDown = (key: KeyEvent) => key.name === "up" || key.name === "down";
const back = (key: KeyEvent, name: "left" | "up") => (key.name === name ? -1 : 1);

/** A text field in a window owns the keyboard: the notes or handoff editor, or an Other answer. */
const typingInWindow = (k: Keyboard) =>
  k.focus.focus() === "window" && (k.shell.docked.window()?.typing === true || k.question.typing());

function selectTab(k: Keyboard, select: () => void): void {
  select();
  k.touch();
}

function pressEscape(k: Keyboard): void {
  const { focus, setFocus, docked } = k.focus;
  const window = docked.window();
  if (k.peeking.id() !== undefined) k.peeking.close();
  else if (focus() === "tray") {
    k.tray.hide();
    setFocus("input");
  } else if (window) {
    if (!window.onEscape?.(docked.focused())) docked.close();
  } else if (focus() === "panel") k.panel.leave();
  else if (focus() === "window" && k.question.typing()) k.question.closeOther();
  else if (focus() === "window" || focus() === "strip") setFocus("input");
  else if (k.shell.active.busy()) k.shell.actions.cancel();
}

/** input → window → tray → strip → input, skipping what isn't shown. */
function nextFocus(k: Keyboard): void {
  const { focus, setFocus } = k.focus;
  if (focus() === "panel") {
    k.panel.leave("window");
    return;
  }
  const order: Focus[] = ["input"];
  if (k.windowShown()) order.push("window");
  if (k.tray.shown()) order.push("tray");
  if (k.attachments.pending().length > 0) order.push("strip");
  setFocus(order[(order.indexOf(focus()) + 1) % order.length] ?? "input");
}

const SHORTCUTS: Shortcut[] = [
  { on: ctrl("p"), run: (k) => k.panel.toggle() },
  { on: ctrl("o"), run: (k) => k.peeking.openLatest() },
  {
    // In the input Ctrl+E is the text area's end-of-line key.
    on: ctrl("e"),
    when: (k) => k.focus.focus() !== "input" && !typingInWindow(k),
    run: (k) => k.setExpanded(!k.expanded()),
  },
  // The active tab's hidden tray comes back.
  { on: ctrl("y"), run: (k) => k.tray.unhide() },
  // Not Ctrl+T: Ghostty and others take that for their own tabs.
  { on: ctrl("n"), run: ({ shell }) => shell.docked.open(sessionsWindow(shell)) },
  {
    // A window that takes typed text keeps the key.
    on: ctrl("x"),
    when: (k) => !typingInWindow(k),
    run: (k) => k.chord.arm(),
  },
  {
    // Only where the terminal tells it from Enter.
    on: (key) => key.ctrl && key.name === "return",
    when: (k) => k.focus.focus() === "input",
    run: (k) => k.unread.sendNow(),
  },
  {
    // Alt+M too: tmux-navigator setups take Ctrl+L before Rig sees it.
    on: (key) => ctrl("l")(key) || (key.meta && key.name === "m"),
    run: ({ shell }) => shell.docked.open(modelWindow(shell)),
  },
  { on: ctrl("g"), run: ({ shell }) => shell.docked.open(handoffWindow(shell)) },
  {
    on: (key) => key.meta && /^[1-9]$/.test(key.name),
    run: (k, key) => selectTab(k, () => k.shell.active.tabs.selectIndex(Number(key.name) - 1)),
  },
  {
    on: (key) => key.meta && (key.name === "left" || key.name === "right"),
    run: (k, key) => selectTab(k, () => k.shell.active.tabs.cycle(back(key, "left"))),
  },
  { on: (key) => key.name === "tab" && key.shift, run: ({ shell }) => cycleMode(shell) },
  { on: (key) => key.name === "escape", run: pressEscape },
  {
    on: isUpDown,
    when: (k) => k.peeking.id() !== undefined,
    run: (k, key) => k.peeking.step(back(key, "up")),
  },
  {
    on: (key) => key.name === "tab",
    when: (k) => (k.windowShown() || k.tray.shown() !== undefined) && !k.prompt.popup.open(),
    run: nextFocus,
  },
];

/** What follows Ctrl+X. Any other key drops it. */
const AFTER_CTRL_X: Shortcut[] = [
  { on: ctrl("s"), run: (k) => k.unread.sendNow() },
  {
    // The picker's draft would go stale.
    on: ctrl("r"),
    when: ({ shell }) => shell.docked.window()?.kind !== "redact",
    run: ({ shell }) => shell.redaction.flip(),
  },
];

function trayKey(k: Keyboard, key: KeyEvent): void {
  const { tray, prompt } = k;
  const { setFocus } = k.focus;
  key.preventDefault();
  if (listKeys(key, tray.shown()?.steps.length ?? 0, tray.cursor(), tray.setCursor)) return;
  // The tray took focus only because the input was empty: typing goes on in the input.
  if (key.name === "return") tray.copy(tray.cursor());
  else if (key.ctrl && key.name === "v") {
    setFocus("input");
    k.attachments.pasteClipboard();
  } else if (PRINTABLE.test(key.sequence) && !key.ctrl && !key.meta) {
    setFocus("input");
    prompt.insert(key.sequence);
  }
}

function windowKey(k: Keyboard, key: KeyEvent): void {
  const window = k.shell.docked.window();
  if (window) {
    if (!window.typing) key.preventDefault();
    window.onKey(key);
  } else k.request.onKey(key);
}

/** Keys the text area doesn't handle itself. */
function inputKey(k: Keyboard, key: KeyEvent): void {
  const { attachments, prompt, shell } = k;
  const { popup } = prompt;
  if (popup.open() && popup.onKey(key)) return;
  const empty = prompt.typed() === "";
  const images = attachments.pending().length > 0;
  if (key.ctrl && key.name === "v") {
    key.preventDefault();
    attachments.pasteClipboard();
  } else if (key.name === "backspace" && empty && images) {
    key.preventDefault();
    attachments.remove();
  } else if (
    // ↑ on an empty input, or Tab with no window open, moves to the image strip.
    ((key.name === "up" && empty) || (key.name === "tab" && !key.shift)) &&
    images &&
    !popup.open()
  ) {
    key.preventDefault();
    attachments.focusStrip();
  } else if (key.name === "up" && empty && k.unread.newest() !== undefined) {
    key.preventDefault();
    k.unread.edit(k.unread.newest() as string);
  } else if (
    key.sequence === "r" &&
    !key.ctrl &&
    empty &&
    shell.active.retryable() &&
    !shell.active.busy()
  ) {
    key.preventDefault();
    shell.actions.relaunch();
  }
}

const AREAS: Record<Focus, (k: Keyboard, key: KeyEvent) => void> = {
  panel(k, key) {
    key.preventDefault();
    k.panel.onKey(key);
  },
  strip(k, key) {
    key.preventDefault();
    k.attachments.onStripKey(key);
  },
  tray: trayKey,
  window: windowKey,
  input: inputKey,
};

export function handleKey(k: Keyboard, key: KeyEvent): void {
  if (ctrl("c")(key)) {
    key.preventDefault();
    k.pressCtrlC();
    return;
  }
  if (k.tooSmall()) return;
  // Before the key is handled, so a returning user sees the recap first and the key still lands.
  k.touch();
  const second = k.chord.armed();
  if (second) k.chord.drop();
  const shortcut = (second ? AFTER_CTRL_X : SHORTCUTS).find(
    (s) => s.on(key) && (s.when?.(k) ?? true),
  );
  if (second) key.preventDefault();
  if (shortcut) {
    key.preventDefault();
    shortcut.run(k, key);
  } else if (!second) AREAS[k.focus.focus()](k, key);
}

/** The tray took focus only because the input was empty: a paste goes to the input, as typing does. */
export function handlePaste(
  { focus, attachments, prompt }: Pick<Keyboard, "focus" | "attachments" | "prompt">,
  event: PasteEvent,
): void {
  if (focus.focus() !== "tray") return;
  focus.setFocus("input");
  attachments.onPaste(event);
  if (event.defaultPrevented) return;
  event.preventDefault();
  prompt.insert(decodePasteBytes(event.bytes));
}
