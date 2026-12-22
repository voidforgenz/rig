/** An image at full width: one waiting to be sent, or one from a sent prompt. */
import { createSignal } from "solid-js";
import { refOf } from "../../attach/store.ts";
import type { ImageRef } from "../../state/events.ts";
import { PreviewBody, sizeLabel } from "../input/attachments.tsx";
import type { RigWindow } from "../model/docked.ts";
import type { Shell } from "../shell.ts";
import { Docked, hints } from "./docked-window.tsx";

/** `pending` images can be removed; `fromStrip` sends focus back to the strip on closing. */
export function previewWindow(
  shell: Shell,
  opts: { source: "pending" | { sent: ImageRef[] }; index: number; fromStrip?: boolean },
): RigWindow {
  const { actions, attachments, docked } = shell;
  const { source } = opts;
  const { pending } = attachments;
  const [index, setIndex] = createSignal(opts.index);
  const refs = (): ImageRef[] => (source === "pending" ? pending().map(refOf) : source.sent);
  const shown = () => refs()[index()];
  const image = () => {
    if (source === "pending") return pending()[index()];
    const ref = shown();
    return ref === undefined ? undefined : actions.imageOf(ref.id);
  };
  const detail = () => {
    const ref = shown();
    return `${index() + 1} of ${refs().length} · ${ref?.name ?? ""} · ${ref ? sizeLabel(ref) : ""}`;
  };
  return {
    kind: "preview",
    focusAfter: () => (opts.fromStrip && pending().length > 0 ? "strip" : undefined),
    onKey(key) {
      const count = refs().length;
      if (key.name === "left" || key.name === "right") {
        setIndex((at) => (at + (key.name === "left" ? -1 : 1) + count) % count);
      } else if (key.sequence === "x" && source === "pending") {
        attachments.remove(index());
        if (pending().length === 0) docked.close();
        else setIndex((at) => Math.min(at, pending().length - 1));
      }
    },
    view: () => (
      <Docked
        shell={shell}
        title="preview"
        detail={detail()}
        footer={hints(shell, `←→ step${source === "pending" ? " · x remove" : ""}`)}
      >
        <PreviewBody image={image()} height={shell.bodyRows()} protocol={shell.imageProtocol} />
      </Docked>
    ),
  };
}
