/** The input line: its text, slash-command completion and what Enter does. */
import type { KeyEvent, TextareaRenderable } from "@opentui/core";
import { type Accessor, createEffect, createMemo, createSignal, on } from "solid-js";
import type { Attachment } from "../../attach/load.ts";
import {
  type CommandMatch,
  type CommandWord,
  commandAt,
  commandSpans,
  completeAt,
  MAX_MATCHES,
} from "../../state/commands.ts";
import type { ActiveSession } from "./active-session.ts";

/** Rig's own commands, as the input needs them (`ui/commands.ts` has the list). */
export interface CommandSet {
  /** Every name Rig runs itself, aliases included. */
  names: readonly string[];
  match(query: string): CommandMatch[];
  /** The command's name when the text is one of Rig's, typed alone. */
  find(text: string): string | undefined;
  run(name: string): void;
}

export interface Prompt {
  /** Called by the text area's ref. */
  attach(textarea: TextareaRenderable): void;
  text: Accessor<string>;
  /** What is typed right now, ahead of the signal. */
  typed(): string;
  empty(): boolean;
  onChange(text: string): void;
  setCursor(at: number): void;
  insert(text: string): void;
  /** Puts a message back, ahead of what is typed. */
  putBack(text: string): void;
  /** Empties the input and returns what it held. */
  take(): string;
  submit(typed: string): void;
  /** Known commands to colour in the text. */
  highlights: Accessor<Array<{ start: number; end: number }>>;
  popup: {
    open(): boolean;
    matches(): CommandMatch[];
    total(): number;
    selected(): number;
    /** Enter sends the highlighted command, rather than only completing the word. */
    sends(): boolean;
    /** Up, down and Tab while it shows. True when it used the key. */
    onKey(key: KeyEvent): boolean;
  };
}

export function createPrompt(opts: {
  active: ActiveSession;
  commands: CommandSet;
  /** The input has focus and no window is open. */
  completing(): boolean;
  pending(): readonly Attachment[];
  send(text: string): void;
}): Prompt {
  const { active, commands } = opts;
  let textarea: TextareaRenderable | undefined;
  const [text, setText] = createSignal("");
  /** The input's cursor, as an offset into its text. */
  const [cursor, setCursor] = createSignal(0);
  const [selected, setSelected] = createSignal(0);
  /** The `/word` at the cursor, anywhere in the input. */
  const word = createMemo(() => commandAt(text(), cursor()));
  const allMatches = createMemo(() => {
    const w = word();
    return w === undefined ? [] : commands.match(w.query);
  });
  const highlights = createMemo(() =>
    commandSpans(
      text(),
      commands.names,
      active
        .view()
        .info()
        .commands.map((c) => c.name),
    ),
  );
  /** Enter runs a lone command at the start; anywhere else it only completes the word. */
  const enterSends = (w: CommandWord, typed: string) =>
    w.atStart && typed.slice(w.end).trim() === "";
  const matches = () => allMatches().slice(0, MAX_MATCHES);
  createEffect(on(text, () => setSelected(0)));
  const open = () => opts.completing() && matches().length > 0;
  const at = () => Math.min(selected(), matches().length - 1);
  const typed = () => textarea?.plainText ?? text();

  /** Replaces the word with `/name ` and puts the cursor after the space. */
  const complete = (w: CommandWord, name: string) => {
    const done = completeAt(typed(), w, name);
    textarea?.setText(done.text);
    if (textarea) textarea.cursorOffset = done.cursor;
    setText(done.text);
    setCursor(done.cursor);
  };

  return {
    attach(r) {
      textarea = r;
    },
    text,
    typed,
    empty: () => text().trim() === "",
    onChange(next) {
      setText(next);
      setCursor(textarea?.cursorOffset ?? next.length);
    },
    setCursor: (offset) => void setCursor(offset),
    insert: (added) => void textarea?.insertText(added),
    putBack(back) {
      const next = [back, typed()].filter((part) => part !== "").join("\n\n");
      textarea?.setText(next);
      if (textarea) textarea.cursorOffset = next.length;
      setText(next);
      setCursor(next.length);
    },
    take() {
      const held = typed();
      textarea?.clear();
      setText("");
      return held;
    },
    submit(line) {
      const w = word();
      const pick = open() ? matches()[at()] : undefined;
      if (pick && w && !enterSends(w, line)) return complete(w, pick.name);
      // A bare command keeps no trailing space from tab completion.
      const sent = pick ? `/${pick.name}` : /^\/\S+\s*$/.test(line) ? line.trim() : line;
      if (sent.trim() === "" && opts.pending().length === 0) return;
      textarea?.clear();
      setText("");
      // A Rig command leaves the images for the next prompt.
      const rig = commands.find(sent);
      if (rig) return commands.run(rig);
      opts.send(sent.trim() === "" ? "" : sent);
    },
    highlights,
    popup: {
      open,
      matches,
      total: () => allMatches().length,
      selected: at,
      sends() {
        const w = word();
        return w !== undefined && enterSends(w, text());
      },
      onKey(key) {
        if (key.name === "up" || key.name === "down") {
          key.preventDefault();
          const step = key.name === "up" ? -1 : 1;
          setSelected((n) => (n + step + matches().length) % matches().length);
          return true;
        }
        if (key.name !== "tab") return false;
        key.preventDefault();
        const pick = matches()[at()];
        const w = word();
        if (pick && w) complete(w, pick.name);
        return true;
      },
    },
  };
}
