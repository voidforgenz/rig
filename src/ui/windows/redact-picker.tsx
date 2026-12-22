import { For, Show } from "solid-js";
import { type PickerState, pickerRows, selectedPreset } from "../../state/redact-picker.ts";
import { useHover } from "../theme/hover.ts";
import { Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

/** Rows before the divider: Off, Default, Strict. */
const PRESETS_SHOWN = 3;

/**
 * The `/redact` rows: Off, Default and Strict, a divider, then the four switches. It draws the
 * model in `state/redact-picker.ts` and takes no keys, so the dock window here and a later
 * settings view can both host it.
 */
export function RedactPicker(props: {
  picker: PickerState;
  /** A click on row i (0-based): move there and toggle or pick it. */
  onPick?(i: number): void;
}) {
  const t = useTheme();
  const rows = () => pickerRows(props.picker);
  const custom = () => selectedPreset(props.picker.draft) === "custom";
  return (
    <box flexDirection="column" marginBottom={1}>
      <For each={rows()}>
        {(row, i) => {
          const hover = useHover();
          const mark = () =>
            row.kind === "preset" ? (row.selected ? "● " : "  ") : row.marked ? "[x] " : "[ ] ";
          const labelColour = () => (row.dim ? t.subtle : row.cursor ? t.fg : t.muted);
          return (
            <>
              <Show when={i() === PRESETS_SHOWN}>
                <text wrapMode="none" fg={t.subtle}>
                  {"  switches"}
                  <Show when={custom()}>
                    <Span fg={t.accent}>{"  custom"}</Span>
                  </Show>
                </text>
              </Show>
              <text
                wrapMode="none"
                truncate
                bg={row.cursor ? t.sel : hover.hovered() ? t.hover : undefined}
                onMouseDown={() => props.onPick?.(i())}
                {...hover.handlers}
              >
                <Span fg={row.cursor ? t.accent : t.subtle}>{row.cursor ? "› " : "  "}</Span>
                <Span fg={row.selected || (row.marked && !row.dim) ? t.accent : t.subtle}>
                  {mark()}
                </Span>
                <Span fg={labelColour()}>{row.label}</Span>
                <Show when={row.hint}>
                  <Span fg={t.subtle}>{`  ${row.hint ?? ""}`}</Span>
                </Show>
              </text>
            </>
          );
        }}
      </For>
    </box>
  );
}
