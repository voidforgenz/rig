/**
 * Redacted mode's saved state: whether it is on and which switches are active, at `~/.rig/redact.json`.
 * A missing file is off. A file that is present but unreadable fails closed: on, with the `me` switch.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { type RedactState, SWITCHES, type Switch } from "../privacy/redact.ts";

const schema = z.object({ on: z.boolean(), switches: z.array(z.string()) });

export function redactPath(home: string): string {
  return join(home, "redact.json");
}

/** Known switches only, in `SWITCHES` order and deduplicated; none left means `["me"]`. */
function normalise(names: readonly string[]): Switch[] {
  const kept = SWITCHES.filter((s) => names.includes(s));
  return kept.length > 0 ? kept : ["me"];
}

/** Never throws. Missing is off; present but unreadable or invalid is on (`recovered`). */
export function readRedact(path: string): { state: RedactState; recovered: boolean } {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { state: { on: false, switches: ["me"] }, recovered: false };
    }
    return { state: { on: true, switches: ["me"] }, recovered: true };
  }
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    if (parsed.success) {
      return {
        state: { on: parsed.data.on, switches: normalise(parsed.data.switches) },
        recovered: false,
      };
    }
  } catch {
    // Invalid JSON falls through to the fail-closed state.
  }
  return { state: { on: true, switches: ["me"] }, recovered: true };
}

/** Writes a temp file and renames it over the state, so no reader sees half a file. May throw. */
export function writeRedact(path: string, state: RedactState): void {
  mkdirSync(dirname(path), { recursive: true });
  const body = { on: state.on, switches: normalise(state.switches) };
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(body, null, 2)}\n`);
  renameSync(temp, path);
}
