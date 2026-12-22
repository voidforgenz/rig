/** /redact: what redacted mode masks. Enter saves the draft, Esc drops it. */
import { createSignal } from "solid-js";
import { activate, openPicker, PICKER_HINT, step } from "../../state/redact-picker.ts";
import type { RigWindow } from "../model/docked.ts";
import type { Shell } from "../shell.ts";
import { Docked, hints } from "./docked-window.tsx";
import { RedactPicker } from "./redact-picker.tsx";

export function redactWindow(shell: Shell): RigWindow {
  const { docked, redaction } = shell;
  const [picker, setPicker] = createSignal(openPicker(redaction.state()));
  return {
    kind: "redact",
    onKey(key) {
      if (key.name === "up" || key.name === "down") {
        setPicker((p) => step(p, key.name === "up" ? -1 : 1));
      } else if (key.sequence === " ") {
        setPicker(activate);
      } else if (key.name === "return") {
        docked.close();
        redaction.apply(picker().draft);
      }
    },
    view: () => (
      <Docked shell={shell} title="redact" footer={hints(shell, PICKER_HINT)}>
        <RedactPicker
          picker={picker()}
          onPick={(cursor) => {
            setPicker((p) => activate({ ...p, cursor }));
            docked.focus();
          }}
        />
      </Docked>
    ),
  };
}
