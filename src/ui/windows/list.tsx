/** A pick list: one line per row, with a cursor and a mark on the current choice. */
import { For, Show } from "solid-js";
import { clip } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { useHover } from "../theme/hover.ts";
import { Indent } from "../theme/indent.tsx";
import { Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

export interface ListRow {
  label: string;
  detail?: string;
  /** Clips the detail to this many cells, after masking. */
  detailCells?: number;
  /** Marks the current choice (model, mode) or an open session. */
  marked?: boolean;
}

export function ListBody(props: {
  rows: ListRow[];
  cursor: number;
  note?: string;
  extra?: string;
  /** A click on row i (0-based): move there and choose it. */
  onPick?(i: number): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  return (
    <box flexDirection="column" marginBottom={1}>
      <For each={props.rows}>
        {(row, i) => {
          const here = () => i() === props.cursor;
          const hover = useHover();
          return (
            <text
              wrapMode="none"
              truncate
              bg={here() ? t.sel : hover.hovered() ? t.hover : undefined}
              onMouseDown={() => props.onPick?.(i())}
              {...hover.handlers}
            >
              <Span fg={here() ? t.accent : t.subtle}>{here() ? "› " : "  "}</Span>
              <Span fg={row.marked ? t.accent : t.subtle}>{row.marked ? "● " : "  "}</Span>
              <Span fg={here() ? t.fg : t.muted}>{clip(show(row.label), 60)}</Span>
              <Show when={row.detail}>
                <Span fg={t.subtle}>
                  {`  ${row.detailCells === undefined ? show(row.detail ?? "") : clip(show(row.detail ?? ""), row.detailCells)}`}
                </Span>
              </Show>
            </text>
          );
        }}
      </For>
      <Show when={props.extra}>
        <Indent>
          <text fg={t.fg} marginTop={1}>
            {props.extra}
          </text>
        </Indent>
      </Show>
      <Show when={props.note}>
        <Indent>
          <text fg={t.subtle} marginTop={1}>
            {show(props.note ?? "")}
          </text>
        </Indent>
      </Show>
    </box>
  );
}
