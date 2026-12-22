/** What the supervisor tells the Rig it starts about an update, in one environment variable. */
import { LATEST_PAGE, releasePage } from "./source.ts";

export const NOTE_VAR = "RIG_UPDATE_NOTE";

export type UpdateNote =
  | { kind: "updated"; version: string }
  | { kind: "undone"; version: string }
  | { kind: "failed"; version: string; reason: string };

export const noteValue = (note: UpdateNote): string => JSON.stringify(note);

/** The notice shown once the screen is up; undefined for a value this Rig can't read. */
export function noteText(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let note: { kind?: unknown; version?: unknown; reason?: unknown };
  try {
    note = JSON.parse(value);
  } catch {
    return undefined;
  }
  const version = String(note?.version);
  if (!/^\d+\.\d+\.\d+$/.test(version)) return undefined;
  if (note.kind === "updated") return `Updated to Rig ${version}. ${releasePage(version)}`;
  if (note.kind === "undone") {
    return `Rig ${version} didn't start here, so Rig went back to the version before it and won't try that one again. ${releasePage(version)}`;
  }
  if (note.kind === "failed") {
    return `Couldn't install Rig ${version}: ${String(note.reason)}. ${LATEST_PAGE}`;
  }
  return undefined;
}
