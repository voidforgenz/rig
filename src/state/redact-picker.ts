/**
 * The `/redact` picker's model. Pure: a draft `RedactState` and a cursor over seven rows. Enter saves the draft, Esc drops it;
 * that is the caller's job. The component in `ui/windows/redact-picker.tsx` only draws what this says.
 */
import { PRESETS, type RedactState, SWITCHES, type Switch } from "../privacy/redact.ts";

export const PICKER_HINT = "space toggle · enter apply · esc cancel";

export interface PickerState {
  draft: RedactState;
  cursor: number;
}

export type PresetId = "off" | "default" | "strict";
export type RowId = PresetId | Switch;

const PRESET_ROWS: readonly PresetId[] = ["off", "default", "strict"];
const ROW_IDS: readonly RowId[] = [...PRESET_ROWS, ...SWITCHES];

const LABELS: Record<RowId, string> = {
  off: "Off",
  default: "Default",
  strict: "Strict",
  me: "you & your machine",
  project: "which project",
  secrets: "secrets",
  work: "the work itself",
};

const HINTS: Partial<Record<RowId, string>> = {
  default: "you & your machine",
  strict: "everything",
};

export interface PickerRow {
  id: RowId;
  kind: "preset" | "switch";
  label: string;
  hint?: string;
  /** A preset row: it is the one in force. */
  selected: boolean;
  /** A switch row: ticked. */
  marked: boolean;
  /** A switch row while redacted mode is off. */
  dim: boolean;
  cursor: boolean;
}

const same = (a: readonly Switch[], b: readonly Switch[]) =>
  a.length === b.length && a.every((s) => b.includes(s));

/** Off, Default or Strict when one is in force; otherwise a custom mix. */
export function selectedPreset(state: RedactState): PresetId | "custom" {
  if (!state.on) return "off";
  if (same(state.switches, PRESETS.default)) return "default";
  if (same(state.switches, PRESETS.strict)) return "strict";
  return "custom";
}

export function openPicker(state: RedactState): PickerState {
  const draft = { on: state.on, switches: [...state.switches] };
  const preset = selectedPreset(draft);
  return { draft, cursor: preset === "custom" ? PRESET_ROWS.length : PRESET_ROWS.indexOf(preset) };
}

export function pickerRows(picker: PickerState): PickerRow[] {
  const { draft, cursor } = picker;
  const preset = selectedPreset(draft);
  return ROW_IDS.map((id, i) => {
    const isPreset = i < PRESET_ROWS.length;
    const hint = HINTS[id];
    return {
      id,
      kind: isPreset ? "preset" : "switch",
      label: LABELS[id],
      ...(hint === undefined ? {} : { hint }),
      selected: isPreset && id === preset,
      marked: !isPreset && draft.switches.includes(id as Switch),
      dim: !isPreset && !draft.on,
      cursor: i === cursor,
    };
  });
}

/** Move the cursor, wrapping at both ends as `/mode` does. */
export function step(picker: PickerState, by: 1 | -1): PickerState {
  return { ...picker, cursor: (picker.cursor + by + ROW_IDS.length) % ROW_IDS.length };
}

/** Space (or a click) on the cursor's row. */
export function activate(picker: PickerState): PickerState {
  const id = ROW_IDS[picker.cursor];
  const { draft } = picker;
  const next = (state: RedactState): PickerState => ({ ...picker, draft: state });
  if (id === "off") return next({ on: false, switches: [...draft.switches] });
  if (id === "default") return next({ on: true, switches: [...PRESETS.default] });
  if (id === "strict") return next({ on: true, switches: [...PRESETS.strict] });
  if (id === undefined) return picker;
  const ticked = draft.switches.includes(id)
    ? draft.switches.filter((s) => s !== id)
    : [...draft.switches, id];
  const ordered = SWITCHES.filter((s) => ticked.includes(s));
  // Nothing left ticked is Off, with Default's switches kept for ctrl+x ctrl+r to bring back.
  if (ordered.length === 0) return next({ on: false, switches: [...PRESETS.default] });
  return next({ on: true, switches: ordered });
}
