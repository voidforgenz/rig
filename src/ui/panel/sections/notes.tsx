/** NOTES: the start of the project's notes. */

import { Show } from "solid-js";
import { ago } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { Indent } from "../../theme/indent.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import type { PanelSection, SectionProps } from "../section.ts";

/** Note lines shown at once; the rest are counted. */
export const NOTES_ROWS = 6;

/** Rows the notes body may take: its lines wrap, and markdown puts a gap between blocks. */
const NOTES_MAX_ROWS = NOTES_ROWS * 2;

/**
 * The notes' markdown up to its `NOTES_ROWS`th non-blank line, blank lines between kept so blocks
 * stay apart, and how many non-blank lines follow.
 */
export function notesPreview(text: string): { shown: string; more: number } {
  const lines = text.split("\n");
  let kept = 0;
  let end = 0;
  let more = 0;
  for (const [i, line] of lines.entries()) {
    if (line.trim() === "") continue;
    if (kept < NOTES_ROWS) {
      kept += 1;
      end = i + 1;
    } else more += 1;
  }
  const start = lines.findIndex((l) => l.trim() !== "");
  return { shown: start < 0 ? "" : lines.slice(start, end).join("\n"), more };
}

function Body(props: SectionProps) {
  const t = useTheme();
  const { lines } = useDisplay();
  const notes = () => notesPreview(props.panel.notes.text);
  return (
    <Indent>
      <box maxHeight={NOTES_MAX_ROWS} overflow="hidden" width={props.inner}>
        <markdown
          content={lines(notes().shown)}
          syntaxStyle={props.panel.syntax}
          fg={t.fg}
          tableOptions={{ style: "columns" }}
        />
      </box>
      <Show when={notes().more > 0}>
        <text fg={t.subtle}>{`+${notes().more} more lines`}</text>
      </Show>
    </Indent>
  );
}

export const notesSection: PanelSection = {
  name: "notes",
  owner: "you",
  empty: "no notes yet · /notes to add",
  quiet: (panel) => panel.notes.text.trim() === "",
  keys({ notes, now }) {
    if (notes.editedAt === undefined) return undefined;
    const text = ago(new Date(notes.editedAt).toISOString(), now);
    return text === undefined ? undefined : [{ text }];
  },
  Body,
};
