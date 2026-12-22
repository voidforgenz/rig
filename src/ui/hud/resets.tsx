import { For } from "solid-js";
import { resetWhen, timeLeft } from "../../state/limits.ts";
import { Bold, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

/** Cells for the longest reset reading, `Tue 12:30pm · 6d`. */
const READING = 16;
/** Cells between a name and its reading. */
const NAME_GAP = 2;

/** One RESETS row: a limit's short name and when it resets; `na` when the account has no such limit. */
export interface ResetRow {
  name: string;
  resetsAt?: number;
  na?: boolean;
}

/** The RESETS column's width for these rows: the longest name, its gap and the longest reading. */
export function resetsWidth(rows: readonly ResetRow[]): number {
  return nameWidth(rows) + NAME_GAP + READING;
}

/** Cells for the longest name among these rows. */
function nameWidth(rows: readonly ResetRow[]): number {
  return Math.max(0, ...rows.map((r) => Bun.stringWidth(r.name)));
}

/** A row's reading: `Tue 4am · 5d`, `n/a`, `—` when the reset is not known, `now` once past. */
export function resetReading(row: ResetRow, now: number): string {
  if (row.na) return "n/a";
  if (row.resetsAt === undefined) return "—";
  if (row.resetsAt <= now) return "now";
  return `${resetWhen(row.resetsAt, now)} · ${timeLeft(row.resetsAt, now)}`;
}

/** The RESETS column: its header, then one row per limit column (at most three). */
export function Resets(props: { rows: readonly ResetRow[]; now: number; width: number }) {
  const t = useTheme();
  /** A name and the gap after it, padded to the longest name. */
  const named = (name: string) =>
    name + " ".repeat(nameWidth(props.rows) - Bun.stringWidth(name) + NAME_GAP);
  return (
    <box flexDirection="column" flexShrink={0} width={props.width}>
      <text wrapMode="none">
        <Bold fg={t.muted}>RESETS</Bold>
      </text>
      <For each={[0, 1, 2]}>
        {(i) => {
          const row = () => props.rows[i];
          const known = () => {
            const r = row();
            return r !== undefined && !r.na && r.resetsAt !== undefined;
          };
          const reading = () => {
            const r = row();
            return r ? resetReading(r, props.now) : "";
          };
          return (
            <text wrapMode="none">
              <Span fg={t.muted}>{named(row()?.name ?? "")}</Span>
              <Span fg={known() ? t.fg : t.muted}>{reading()}</Span>
            </text>
          );
        }}
      </For>
    </box>
  );
}
