import { type Accessor, For, type JSX, Show } from "solid-js";
import { isShell as shownAsCommand } from "../../detectors/tools.ts";
import type { PermissionOption } from "../../state/events.ts";
import type { TranscriptItem } from "../../state/transcript.ts";
import type { WaitingRequest } from "../../state/waiting.ts";
import { useDisplay } from "../redact-context.ts";
import { useHover } from "../theme/hover.ts";
import { Indent } from "../theme/indent.tsx";
import { pulse } from "../theme/motion.ts";
import { GUTTER, TEXT } from "../theme/spacing.ts";
import { Bold, Chip, Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";

const KIND_KEYS: Record<PermissionOption["kind"], string> = {
  allow_once: "a",
  allow_always: "A",
  reject_once: "d",
  reject_always: "D",
};

/** One key per option: a/A/d/D by kind, or 1..9 when two options share a kind. */
export function optionKeys(options: readonly PermissionOption[]): string[] {
  const byKind = options.map((o) => KIND_KEYS[o.kind]);
  return new Set(byKind).size === byKind.length ? byKind : options.map((_, i) => String(i + 1));
}

/**
 * A key and its label on a solid button: `primary` on `fill` (warn unless given), the rest on the
 * border colour.
 */
export function KeyButton(props: {
  keyLabel: string;
  label: string;
  primary: boolean;
  fill?: string;
  onPick(): void;
}) {
  const t = useTheme();
  const hover = useHover();
  const bg = () => (hover.hovered() ? t.hover : props.primary ? (props.fill ?? t.warn) : t.border);
  return (
    <box flexShrink={0} marginRight={2}>
      <text
        fg={props.primary && !hover.hovered() ? t.bg : t.fg}
        bg={bg()}
        wrapMode="none"
        onMouseDown={() => props.onPick()}
        {...hover.handlers}
      >
        <Bold>{` ${props.keyLabel}`}</Bold>
        <Span>{`  ${props.label} `}</Span>
      </text>
    </box>
  );
}

/**
 * A blocking request docked above the input: no outline, a tinted title band with a
 * chip, a body on `raised`, and a key-hint footer when there is one. `warn` tint for permissions,
 * `accent` for questions and plans, `ok` for the fresh start.
 */
export function DockWindow(props: {
  title: string;
  /** Muted, after ` · `. */
  detail?: string;
  chip: string;
  tint: "warn" | "accent" | "ok";
  position: string;
  focused: boolean;
  footer?: string;
  /** With `frame`, the chip breathes (the permission `!`). */
  frame?: number;
  motion?: boolean;
  children: JSX.Element;
  /** A click anywhere on the window. */
  onFocus?(): void;
}) {
  const t = useTheme();
  const { show } = useDisplay();
  const color = () => (props.tint === "warn" ? t.warn : props.tint === "ok" ? t.ok : t.accent);
  const band = () =>
    props.tint === "warn" ? t.warnBand : props.tint === "ok" ? t.okBand : t.accentBand;
  const chipBg = () =>
    props.frame === undefined ? color() : pulse(t, color(), props.frame, props.motion ?? false);
  const right = () => [props.position, props.focused ? "esc back" : ""].filter(Boolean).join("  ");
  return (
    <box
      flexShrink={0}
      marginBottom={1}
      onMouseDown={() => props.onFocus?.()}
      flexDirection="column"
    >
      <box
        flexDirection="row"
        justifyContent="space-between"
        paddingLeft={GUTTER}
        paddingRight={GUTTER}
        backgroundColor={band()}
      >
        <text wrapMode="none" truncate>
          <Chip text={props.chip} bg={chipBg()} />
          <Span> </Span>
          <Bold fg={color()}>{props.title}</Bold>
          <Span fg={t.muted}>{props.detail ? ` · ${show(props.detail)}` : ""}</Span>
        </text>
        <text fg={t.subtle} flexShrink={0}>
          {right()}
        </text>
      </box>
      <box
        paddingLeft={GUTTER}
        paddingRight={GUTTER}
        backgroundColor={t.raised}
        flexDirection="column"
      >
        {props.children}
      </box>
      <Show when={props.footer}>
        <box paddingLeft={TEXT} paddingRight={GUTTER} backgroundColor={t.raised}>
          <text fg={t.subtle} wrapMode="none" truncate>
            {props.footer}
          </text>
        </box>
      </Show>
    </box>
  );
}

/** Question and plan bodies come in as children (the window files). */
export function RequestWindow(props: {
  request: WaitingRequest;
  total: number;
  item: TranscriptItem | undefined;
  focused: boolean;
  /** The frame counter and motion switch, for the permission chip's pulse. */
  frame: number;
  motion: boolean;
  children?: JSX.Element;
  onFocus?(): void;
  /** A click on a permission option. */
  onPick?(optionId: string): void;
  /**
   * A question form's step: the header it's on, or the review; whether it has tabs; and, with tabs,
   * the band's counter (`2 of 4`, or `review`) in place of the request count.
   */
  questionStep?:
    | { header: string; tabs: boolean; review: boolean; position?: string | undefined }
    | undefined;
}) {
  const t = useTheme();
  const { show, command } = useDisplay();
  const permission = () =>
    props.item?.kind === "permission" && !props.item.isPlanApproval ? props.item : undefined;
  const question = () => (props.item?.kind === "question" ? props.item : undefined);
  const detail = () => {
    if (props.request.kind === "question") {
      return props.questionStep?.header ?? question()?.questions[0]?.header;
    }
    if (props.request.kind === "plan") return "approve to start";
    return permission()?.toolName;
  };
  const shell = () => {
    const p = permission();
    return p !== undefined && shownAsCommand(p);
  };
  const title = () => (shell() ? command(props.request.title) : show(props.request.title));
  const keys = () => {
    if (props.request.kind === "question") {
      if (props.questionStep?.review) return "←→ question · enter send · x decline";
      const tabs = props.questionStep?.tabs ? "←→ question · " : "";
      return `${tabs}↑↓ move · 1-9 pick · space toggle · enter confirm · x decline`;
    }
    if (props.request.kind === "plan") return "1-9 choose · ↑↓ scroll";
    return undefined;
  };
  const footer = () => (props.focused ? keys() : "tab to answer · you can keep typing");
  const isPermission = () => props.request.kind === "permission";
  return (
    <DockWindow
      title={props.request.kind}
      detail={detail()}
      chip={
        props.request.kind === "permission" ? "!" : props.request.kind === "question" ? "?" : "›"
      }
      tint={isPermission() ? "warn" : "accent"}
      position={props.questionStep?.position ?? `1 of ${props.total}`}
      focused={props.focused}
      footer={footer()}
      frame={isPermission() ? props.frame : undefined}
      motion={props.motion}
      onFocus={() => props.onFocus?.()}
    >
      <Show when={!question()}>
        <Indent>
          <text fg={t.fg} wrapMode="word">
            <Show when={isPermission() && shell()}>
              <Span fg={t.subtle}>{"$ "}</Span>
            </Show>
            <Bold>{title()}</Bold>
          </text>
        </Indent>
      </Show>
      <Show when={permission()}>
        {(p: Accessor<Extract<TranscriptItem, { kind: "permission" }>>) => (
          <Indent>
            <box flexDirection="row" marginTop={1} flexWrap="wrap">
              <For each={p().options}>
                {(option, i) => (
                  <KeyButton
                    keyLabel={optionKeys(p().options)[i()] as string}
                    label={show(option.name)}
                    primary={option.kind === "allow_once"}
                    onPick={() => props.onPick?.(option.optionId)}
                  />
                )}
              </For>
            </box>
          </Indent>
        )}
      </Show>
      {props.children}
    </DockWindow>
  );
}
