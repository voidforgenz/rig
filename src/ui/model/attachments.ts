/** Images attached to the input, sent with the next prompt, and the strip that shows them. */
import { homedir } from "node:os";
import { decodePasteBytes, type KeyEvent, type PasteEvent } from "@opentui/core";
import { type Accessor, createSignal } from "solid-js";
import type { Attachment, Loaded } from "../../attach/load.ts";
import { imagePathsFromPaste } from "../../attach/paste.ts";
import type { SessionActions } from "../actions.ts";
import { isCountCard, stripSlots } from "../input/attachments.tsx";

export interface Attachments {
  pending: Accessor<Attachment[]>;
  /** Removes one by index; the last when none is given. */
  remove(index?: number): void;
  /** Empties the strip and returns what it held. */
  take(): Attachment[];
  /** Puts a message's images back, ahead of the others. */
  putBack(images: readonly Attachment[]): void;
  /** The highlighted tile while the strip has focus. */
  cursor: Accessor<number>;
  focusStrip(): void;
  /** A paste of nothing but image paths attaches them instead of inserting the text. */
  onPaste(event: PasteEvent): void;
  pasteClipboard(): void;
  onStripKey(key: KeyEvent): void;
}

export function createAttachments(opts: {
  actions: Pick<SessionActions, "attachPaths" | "attachClipboard" | "notice">;
  setFocus(to: "input" | "strip"): void;
  /** Opens the preview from the strip. */
  preview(index: number): void;
}): Attachments {
  const { actions, setFocus } = opts;
  const [pending, setPending] = createSignal<Attachment[]>([]);
  const [cursor, setCursor] = createSignal(0);
  const add = (results: Loaded[]) => {
    const added: Attachment[] = [];
    for (const r of results) {
      if (r.ok) added.push(r.attachment);
      else actions.notice(`Couldn't attach ${r.name}: ${r.reason}.`);
    }
    if (added.length > 0) setPending((list) => [...list, ...added]);
  };
  const remove = (index = pending().length - 1) =>
    void setPending((list) => list.filter((_, i) => i !== index));
  return {
    pending,
    remove,
    take() {
      const images = pending();
      setPending([]);
      return images;
    },
    putBack: (images) => void setPending((list) => [...images, ...list]),
    cursor,
    focusStrip() {
      setCursor(0);
      setFocus("strip");
    },
    onPaste(event) {
      const paths = imagePathsFromPaste(decodePasteBytes(event.bytes), homedir());
      if (paths === undefined) return;
      event.preventDefault();
      void actions.attachPaths(paths).then(add);
    },
    pasteClipboard: () =>
      void actions.attachClipboard().then((r) => {
        if (r) add([r]);
      }),
    onStripKey(key) {
      const slots = stripSlots(pending().length);
      const at = Math.min(cursor(), slots - 1);
      if (key.name === "left" || key.name === "right") {
        setCursor((at + (key.name === "left" ? -1 : 1) + slots) % slots);
      } else if (key.name === "return") {
        opts.preview(at);
      } else if (key.name === "down" || key.name === "tab") {
        setFocus("input");
      } else if (key.sequence === "x" && !isCountCard(pending().length, at)) {
        // The +N card stands for several images, so x there removes nothing.
        remove(at);
        if (pending().length === 0) setFocus("input");
        else setCursor(Math.min(at, stripSlots(pending().length) - 1));
      }
    },
  };
}
