import { describe, expect, test } from "bun:test";
import type { RedactState } from "../../../src/privacy/redact.ts";
import {
  activate,
  openPicker,
  PICKER_HINT,
  type PickerState,
  pickerRows,
  selectedPreset,
  step,
} from "../../../src/state/redact-picker.ts";

const at = (draft: RedactState, cursor: number): PickerState => ({ draft, cursor });
const OFF: RedactState = { on: false, switches: ["me"] };
const DEFAULT: RedactState = { on: true, switches: ["me"] };
const STRICT: RedactState = { on: true, switches: ["me", "project", "secrets", "work"] };

describe("rows", () => {
  test("Off, Default, Strict, then the four switches in order, with the brief's labels", () => {
    const rows = pickerRows(at(DEFAULT, 0));
    expect(rows.map((r) => r.id)).toEqual([
      "off",
      "default",
      "strict",
      "me",
      "project",
      "secrets",
      "work",
    ]);
    expect(rows.map((r) => r.label)).toEqual([
      "Off",
      "Default",
      "Strict",
      "you & your machine",
      "which project",
      "secrets",
      "the work itself",
    ]);
    expect(rows[1]?.hint).toBe("you & your machine");
    expect(rows[2]?.hint).toBe("everything");
  });

  test("the key hint line", () => {
    expect(PICKER_HINT).toBe("space toggle · enter apply · esc cancel");
  });
});

describe("what is selected", () => {
  test("off: the Off row, switches dimmed with their saved marks", () => {
    const state: RedactState = { on: false, switches: ["me", "work"] };
    const view = pickerRows(at(state, 0));
    expect(selectedPreset(state)).toBe("off");
    expect(view.filter((r) => r.kind === "preset" && r.selected).map((r) => r.id)).toEqual(["off"]);
    const switches = view.filter((r) => r.kind === "switch");
    expect(switches.every((r) => r.dim)).toBe(true);
    expect(switches.filter((r) => r.marked).map((r) => r.id)).toEqual(["me", "work"]);
  });

  test("on: Default or Strict when the switches match exactly, in any order", () => {
    expect(selectedPreset(DEFAULT)).toBe("default");
    expect(selectedPreset(STRICT)).toBe("strict");
    expect(selectedPreset({ on: true, switches: ["work", "secrets", "project", "me"] })).toBe(
      "strict",
    );
  });

  test("on with any other mix is custom: no preset row selected, switches not dimmed", () => {
    const state: RedactState = { on: true, switches: ["me", "work"] };
    expect(selectedPreset(state)).toBe("custom");
    const view = pickerRows(at(state, 0));
    expect(view.some((r) => r.kind === "preset" && r.selected)).toBe(false);
    expect(view.filter((r) => r.kind === "switch").some((r) => r.dim)).toBe(false);
  });

  test("opening puts the cursor on the selected preset, or the first switch for custom", () => {
    expect(openPicker(OFF).cursor).toBe(0);
    expect(openPicker(DEFAULT).cursor).toBe(1);
    expect(openPicker(STRICT).cursor).toBe(2);
    expect(openPicker({ on: true, switches: ["work"] }).cursor).toBe(3);
  });

  test("opening copies the state", () => {
    const state: RedactState = { on: true, switches: ["me"] };
    const picker = openPicker(state);
    expect(picker.draft).toEqual(state);
    expect(picker.draft.switches).not.toBe(state.switches);
  });
});

describe("the cursor", () => {
  test("wraps at both ends, as /mode does", () => {
    expect(step(at(OFF, 0), -1).cursor).toBe(6);
    expect(step(at(OFF, 6), 1).cursor).toBe(0);
    expect(step(at(OFF, 2), 1).cursor).toBe(3);
  });
});

describe("activate", () => {
  test("Off turns it off and keeps the switches", () => {
    const next = activate(at({ on: true, switches: ["me", "work"] }, 0));
    expect(next.draft).toEqual({ on: false, switches: ["me", "work"] });
  });

  test("Default turns it on and replaces the switches", () => {
    expect(activate(at(STRICT, 1)).draft).toEqual(DEFAULT);
    expect(activate(at({ on: false, switches: ["work"] }, 1)).draft).toEqual(DEFAULT);
  });

  test("Strict turns it on with all four", () => {
    expect(activate(at(OFF, 2)).draft).toEqual(STRICT);
  });

  test("a switch toggles and turns it on", () => {
    expect(activate(at(DEFAULT, 4)).draft).toEqual({ on: true, switches: ["me", "project"] });
    expect(activate(at({ on: true, switches: ["me", "project"] }, 4)).draft).toEqual(DEFAULT);
    expect(activate(at({ on: false, switches: ["me"] }, 6)).draft).toEqual({
      on: true,
      switches: ["me", "work"],
    });
  });

  test("switches stay in SWITCHES order", () => {
    const next = activate(at({ on: true, switches: ["work"] }, 3));
    expect(next.draft.switches).toEqual(["me", "work"]);
  });

  test("unticking every switch saves as off with Default's switches", () => {
    expect(activate(at(DEFAULT, 3)).draft).toEqual({ on: false, switches: ["me"] });
    expect(activate(at({ on: true, switches: ["work"] }, 6)).draft).toEqual({
      on: false,
      switches: ["me"],
    });
  });

  test("the cursor stays where it is, and the input is not mutated", () => {
    const before = at(DEFAULT, 4);
    const next = activate(before);
    expect(next.cursor).toBe(4);
    expect(before.draft).toEqual(DEFAULT);
  });
});
