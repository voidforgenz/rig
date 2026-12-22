import { For } from "solid-js";
import type { TranscriptState } from "../../state/transcript.ts";
import { spinnerFrame } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { Indent } from "../theme/indent.tsx";
import { MARK } from "../theme/spacing.ts";
import { Bold, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

/** Rows of a thought the ticker column shows under its heading. */
export const THINKING_ROWS = 6;

/**
 * The running turn's newest thought with any text: what the ticker column shows while Claude
 * works. `live` while its span is still open. Nothing between turns, or when the model sends none.
 */
export function liveThought(
  tr: TranscriptState,
  busy: boolean,
): { key: string; text: string; live: boolean } | undefined {
  if (!busy) return undefined;
  for (let i = tr.items.length - 1; i >= 0; i--) {
    const item = tr.items[i];
    if (item === undefined || item.kind === "user") return undefined;
    if (item.kind === "thought" && item.text.trim() !== "") {
      return { key: item.key, text: item.text, live: tr.times[item.key]?.endedAt === undefined };
    }
  }
  return undefined;
}

/** `text` wrapped by word to `width` cells, blank lines dropped; the last `rows` lines. */
export function tailLines(text: string, width: number, rows: number): string[] {
  if (width <= 0 || rows <= 0) return [];
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      let rest = word;
      // A word wider than the column is cut by character, so a wide one is never split.
      while (Bun.stringWidth(rest) > width) {
        if (line !== "") {
          lines.push(line);
          line = "";
        }
        let cut = "";
        for (const char of rest) {
          if (Bun.stringWidth(cut + char) > width) break;
          cut += char;
        }
        if (cut === "") return lines.slice(-rows);
        lines.push(cut);
        rest = rest.slice(cut.length);
      }
      if (rest === "") continue;
      if (line === "") line = rest;
      else if (Bun.stringWidth(line) + 1 + Bun.stringWidth(rest) <= width) line += ` ${rest}`;
      else {
        lines.push(line);
        line = rest;
      }
    }
    if (line !== "") lines.push(line);
  }
  return lines.slice(-rows);
}

/** A heading, then the tail of the thought as it arrives. */
export function Thinking(props: { text: string; live: boolean; width: number; tick: number }) {
  const t = useTheme();
  const { show } = useDisplay();
  const lines = () => tailLines(show(props.text), props.width - MARK, THINKING_ROWS);
  return (
    <box flexDirection="column" flexShrink={0} marginBottom={1}>
      <text wrapMode="none">
        <Span fg={t.accent}>{`${props.live ? spinnerFrame(props.tick) : " "} `}</Span>
        <Bold fg={t.muted}>{props.live ? "thinking" : "thought"}</Bold>
      </text>
      <Indent>
        <For each={lines()}>
          {(line) => (
            <text wrapMode="none" fg={t.muted}>
              {line}
            </text>
          )}
        </For>
      </Indent>
    </box>
  );
}
