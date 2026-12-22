import type { CursorChangeEvent, PasteEvent, SyntaxStyle, TextareaRenderable } from "@opentui/core";
import { createEffect, For, Show } from "solid-js";
import type { CommandMatch } from "../../state/commands.ts";
import { clip, pad } from "../../text/format.ts";
import { useDisplay } from "../redact-context.ts";
import { GUTTER, TEXT } from "../theme/spacing.ts";
import { Bold, Span } from "../theme/span.tsx";
import type { Theme } from "../theme/theme.ts";
import { useTheme } from "../theme/theme-context.ts";
import { ActivitySpans } from "../transcript/activity.tsx";
import type { Activity } from "../transcript/liveness.ts";

/** Longest command name the name column grows to; longer names push their description over. */
const NAME_COLUMN_MAX = 20;

/**
 * Slash-command list above the input: a flat title band with the match count, then names in one
 * padded column, muted descriptions and a right-aligned `rig` tag.
 */
export function CommandPopup(props: { matches: CommandMatch[]; total: number; selected: number }) {
  const t = useTheme();
  const { show } = useDisplay();
  /** Rig's own commands are constants; an agent's are its own text, so they go through the hook. */
  const nameOf = (m: CommandMatch) => (m.source === "agent" ? show(m.name) : m.name);
  const describe = (m: CommandMatch) =>
    m.source === "agent" ? show(m.description) : m.description;
  const nameWidth = () =>
    Math.min(NAME_COLUMN_MAX, Math.max(...props.matches.map((m) => nameOf(m).length + 1))) + 2;
  return (
    <box flexDirection="column" flexShrink={0}>
      <box
        flexDirection="row"
        justifyContent="space-between"
        paddingLeft={TEXT}
        paddingRight={GUTTER}
        backgroundColor={t.raised}
      >
        <text fg={t.muted}>{"COMMANDS"}</text>
        <text fg={t.subtle}>{String(props.total)}</text>
      </box>
      <box flexDirection="column" paddingTop={1}>
        <For each={props.matches}>
          {(m, i) => {
            const here = () => i() === props.selected;
            return (
              <box
                flexDirection="row"
                justifyContent="space-between"
                paddingX={GUTTER}
                backgroundColor={here() ? t.sel : undefined}
              >
                <text wrapMode="none" truncate flexShrink={1}>
                  <Span fg={here() ? t.accent : t.subtle}>{here() ? "› " : "  "}</Span>
                  <Span fg={t.fg}>{pad(`/${nameOf(m)}`, nameWidth())}</Span>
                  <Span fg={t.subtle}>{clip(describe(m), 80)}</Span>
                </text>
                <Show when={m.source === "rig"}>
                  <text fg={t.muted} flexShrink={0}>
                    {" rig"}
                  </text>
                </Show>
              </box>
            );
          }}
        </For>
      </box>
    </box>
  );
}

/** Cells the footer line spends beside its text: 2 padding each side and 1 gap before the model. */
export const FOOTER_CHROME = 5;

/** The block's rows with a one-line prompt: padding, prompt, padding, footer, padding. */
export const INPUT_ROWS = 5;
/** The sunken strip round the input block; the sidebar feet align with it. */
export const INPUT_SURROUND = { top: 1, bottom: 1, x: 2 };

/** Key hints in display order, each with its place in the drop order (lower goes first). */
export interface HintPart {
  text: string;
  drop: number;
}

/**
 * The hint line that fits `room` cells: whole segments only, lowest drop order removed first.
 * With room for none, the line is empty rather than a partial segment.
 */
export function fitHint(parts: readonly HintPart[], room: number): string {
  const kept = [...parts];
  const join = () => kept.map((p) => p.text).join(" · ");
  while (kept.length > 0 && join().length > room) {
    const lowest = kept.reduce((a, b) => (b.drop < a.drop ? b : a));
    kept.splice(kept.indexOf(lowest), 1);
  }
  return join();
}

export const INPUT_HINT = "Ask Claude, or type / for commands";

/** The style a known command gets in the input. */
export const COMMAND_STYLE = "rig.command";

/**
 * A text range as the textarea's highlights count it: they skip newlines, while text offsets and
 * the cursor count them.
 */
export function highlightRange(
  text: string,
  range: { start: number; end: number },
): { start: number; end: number } {
  const before = (at: number) => text.slice(0, at).split("\n").length - 1;
  return { start: range.start - before(range.start), end: range.end - before(range.end) };
}

/**
 * Enter sends. Newline: Shift+Enter where the terminal reports it (kitty / CSI u), Meta+Enter (ESC
 * then CR, which many terminals send for Shift+Enter and which tmux passes through without
 * extended keys; Claude Code treats it the same way), and Ctrl+J everywhere.
 */
export const NEWLINE_BINDINGS = [
  { name: "return", action: "submit" as const },
  { name: "kpenter", action: "submit" as const },
  { name: "linefeed", action: "newline" as const },
  { name: "return", shift: true, action: "newline" as const },
  { name: "return", meta: true, action: "newline" as const },
];

/** Permission-mode label colours: riskier modes read warmer. */
const MODE_TOKENS: Record<string, "muted" | "accent" | "ok" | "warn" | "danger"> = {
  default: "muted",
  acceptEdits: "accent",
  plan: "ok",
  auto: "warn",
  bypassPermissions: "danger",
};

export function modeColour(t: Theme, modeId: string | undefined): string {
  const token = modeId === undefined ? undefined : MODE_TOKENS[modeId];
  return token ? t[token] : t.subtle;
}

export interface InputBlockProps {
  focused: boolean;
  /** Left side of the footer line; key hints by default. */
  hint: string;
  model?: string;
  /** Reasoning effort, drawn after the model; absent on local tabs and at `default`. */
  effort?: string;
  /** Display name of the permission mode, and its id for the colour. */
  mode?: string;
  modeId?: string;
  onSubmit(text: string): void;
  /** Runs before the text is inserted; `preventDefault()` keeps it out. */
  onPaste?(event: PasteEvent): void;
  onTextChange(text: string): void;
  /** The cursor moved; its offset into the text. */
  onCursorChange?(offset: number): void;
  /** Holds COMMAND_STYLE. */
  syntax?: SyntaxStyle;
  /** Text ranges to draw in COMMAND_STYLE. */
  highlights?: ReadonlyArray<{ start: number; end: number }>;
  ref(textarea: TextareaRenderable): void;
  /** A click on the block. */
  onFocus?(): void;
  /** What a running turn is doing; shown first on the footer line. */
  activity?: Activity & { frame: number; motion: boolean };
}

/**
 * One raised block: a padding row, the prompt, a padding row, the footer line
 * (activity, key hints, model and mode in its risk colour) and a padding row, 2 cells in from each
 * edge.
 */
export function InputBlock(props: InputBlockProps) {
  const t = useTheme();
  let textarea: TextareaRenderable | undefined;

  createEffect(() => {
    if (props.focused) textarea?.focus();
    else textarea?.blur();
  });

  createEffect(() => {
    const ranges = props.highlights ?? [];
    const styleId = props.syntax?.getStyleId(COMMAND_STYLE);
    if (!textarea || styleId === undefined || styleId === null) return;
    const text = textarea.plainText;
    textarea.clearAllHighlights();
    for (const r of ranges)
      textarea.addHighlightByCharRange({ ...highlightRange(text, r), styleId });
  });

  return (
    <box
      flexShrink={0}
      flexDirection="column"
      paddingX={2}
      paddingBottom={1}
      backgroundColor={t.raised}
      onMouseDown={() => props.onFocus?.()}
    >
      <box flexDirection="row" paddingY={1}>
        <text fg={props.focused ? t.accent : t.subtle} flexShrink={0}>
          <Bold fg={props.focused ? t.accent : t.subtle}>{"›"}</Bold>
          {"  "}
        </text>
        <textarea
          ref={(r: TextareaRenderable) => {
            textarea = r;
            props.ref(r);
          }}
          flexGrow={1}
          minHeight={1}
          maxHeight={8}
          placeholder={INPUT_HINT}
          placeholderColor={t.subtle}
          textColor={t.fg}
          focusedTextColor={t.fg}
          backgroundColor={t.raised}
          focusedBackgroundColor={t.raised}
          syntaxStyle={props.syntax}
          onCursorChange={(_: CursorChangeEvent) =>
            props.onCursorChange?.(textarea?.cursorOffset ?? 0)
          }
          cursorColor={t.accent}
          wrapMode="word"
          keyBindings={NEWLINE_BINDINGS}
          onSubmit={() => {
            if (textarea) props.onSubmit(textarea.plainText);
          }}
          onContentChange={() => props.onTextChange(textarea?.plainText ?? "")}
          onPaste={(event: PasteEvent) => props.onPaste?.(event)}
        />
      </box>
      <box flexDirection="row" justifyContent="space-between" gap={1}>
        <text wrapMode="none" truncate>
          <Show when={props.activity}>
            {(a: () => NonNullable<InputBlockProps["activity"]>) => (
              <>
                <ActivitySpans {...a()} />
                <Show when={props.hint}>{"  "}</Show>
              </>
            )}
          </Show>
          <Span fg={t.subtle}>{props.hint}</Span>
        </text>
        <text wrapMode="none" flexShrink={0}>
          <Span fg={t.muted}>{props.model ?? ""}</Span>
          <Show when={props.model && props.effort}>
            <Span fg={t.subtle}>{" · "}</Span>
            <Span fg={t.muted}>{props.effort}</Span>
          </Show>
          <Show when={props.model && props.mode}>
            <Span fg={t.subtle}>{" · "}</Span>
          </Show>
          <Show when={props.mode}>
            {(mode: () => string) => <Span fg={modeColour(t, props.modeId)}>{mode()}</Span>}
          </Show>
        </text>
      </box>
    </box>
  );
}
