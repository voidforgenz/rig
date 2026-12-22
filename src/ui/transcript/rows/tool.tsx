/** One tool call: its status, its permission while it waits, and its output once opened. */

import type { BoxRenderable, SyntaxStyle } from "@opentui/core";
import { createTwoFilesPatch } from "diff";
import { type Accessor, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { isShell } from "../../../detectors/tools.ts";
import type { ToolContent } from "../../../state/events.ts";
import { clockSpan, diffBar, spinnerFrame } from "../../../text/format.ts";
import { useDisplay } from "../../redact-context.ts";
import { useHover } from "../../theme/hover.ts";
import { pulse } from "../../theme/motion.ts";
import { NEST } from "../../theme/spacing.ts";
import { Bold, Span } from "../../theme/span.tsx";
import { useTheme } from "../../theme/theme-context.ts";
import { LineRow } from "../line-row.tsx";
import { type PermissionItem, permissionOf } from "../permissions.ts";
import { type RowProps, runningFor } from "../row.ts";
import { diffCounts } from "../session-log.ts";
import { isQueryTitle, oneLine, shownLabel } from "../tool-label.ts";

export function ToolRow(props: RowProps<"tool">) {
  const t = useTheme();
  const display = useDisplay();
  const { show } = display;
  const permission = () => permissionOf(props.transcript, props.item.toolCallId);
  const label = () => shownLabel(props.item, display);
  const hover = useHover();
  /** A multi-line title shows collapsed on the row; the open body carries the full text. */
  const collapsed = () => oneLine(props.item.title) !== props.item.title;
  const openable = () => collapsed() || props.item.content.length > 0;
  const node = () => {
    const p = permission();
    if (p && !p.outcome) return { char: "◉", fg: t.warn };
    if (p?.outcome?.allowed === false) return { char: "✗", fg: t.danger };
    switch (props.item.status) {
      case "in_progress":
      case "pending":
        return { char: spinnerFrame(props.tick), fg: t.accent };
      case "failed":
        return { char: "✗", fg: t.danger };
      default:
        return { char: "✓", fg: t.ok };
    }
  };
  return (
    <Show
      when={permission() && !permission()?.outcome}
      fallback={
        <LineRow glyph={node()}>
          <box
            backgroundColor={openable() && hover.hovered() ? t.hover : undefined}
            onMouseDown={() => openable() && props.onToggleRow?.(props.item.key)}
            {...hover.handlers}
          >
            <text wrapMode="none" truncate>
              <Span fg={t.fg}>{label().name}</Span>
              <Span fg={t.muted}>{label().detail ? `  ${label().detail}` : ""}</Span>
              <Show
                when={permission()}
                fallback={
                  <ToolStatus
                    status={props.item.status}
                    elapsed={runningFor(props, props.item.key)}
                    diffs={props.item.content}
                  />
                }
              >
                {(p: Accessor<PermissionItem>) => (
                  <Switch>
                    <Match when={p().outcome?.allowed === false}>
                      <Span fg={t.danger}>{`  ${show(p().outcome?.label ?? "")}`}</Span>
                    </Match>
                    <Match when={true}>
                      <ToolStatus
                        status={props.item.status}
                        elapsed={runningFor(props, props.item.key)}
                        diffs={props.item.content}
                      />
                    </Match>
                  </Switch>
                )}
              </Show>
            </text>
          </box>
          <Show when={(props.expanded || props.openRows.has(props.item.key)) && openable()}>
            <box paddingLeft={NEST} flexDirection="column">
              <Show when={collapsed()}>
                <text wrapMode="word" fg={t.muted}>
                  {isShell(props.item) || isQueryTitle(props.item)
                    ? display.command(props.item.title)
                    : display.show(props.item.title)}
                </text>
              </Show>
              <For each={props.item.content}>{(c) => <ToolBody content={c} {...props} />}</For>
            </box>
          </Show>
        </LineRow>
      }
    >
      <WaitingRow
        name={label().name}
        detail={label().detail ?? ""}
        since={props.transcript.times[permission()?.key ?? ""]?.startedAt}
        now={props.now}
        tick={props.tick}
        motion={props.motion ?? false}
      />
    </Show>
  );
}

const WAITING_LABEL = "waiting on you";

/** A permission waiting on a tool: the whole row tinted, `◉` pulsing, the wait at the right end. */
function WaitingRow(props: {
  name: string;
  detail: string;
  since: number | undefined;
  now: number;
  tick: number;
  motion: boolean;
}) {
  const t = useTheme();
  const [width, setWidth] = createSignal(0);
  let box: BoxRenderable | undefined;
  const left = () => `${props.name}${props.detail ? `  ${props.detail}` : ""}`;
  const clock = () => (props.since === undefined ? "" : ` ${clockSpan(props.now - props.since)}`);
  const narrow = () =>
    width() > 0 && left().length + 2 + WAITING_LABEL.length + clock().length > width();
  return (
    <LineRow
      band={t.warnBand}
      glyph={{ char: "◉", fg: pulse(t, t.warn, props.tick, props.motion) }}
    >
      <box
        flexDirection="row"
        ref={(b: BoxRenderable) => {
          box = b;
          setWidth(b.width);
        }}
        onSizeChange={() => box && setWidth(box.width)}
      >
        <text wrapMode="none" truncate flexGrow={1} flexShrink={1}>
          <Bold fg={t.warn}>{props.name}</Bold>
          <Bold fg={t.fg}>{props.detail ? `  ${props.detail}` : ""}</Bold>
        </text>
        <text wrapMode="none" flexShrink={0} fg={t.warn}>
          {` ${narrow() ? "waiting" : WAITING_LABEL}${clock()}`}
        </text>
      </box>
    </LineRow>
  );
}

function ToolStatus(props: {
  status: string;
  /** How long a running call has been going. */
  elapsed?: string | undefined;
  diffs: ToolContent[];
}) {
  const t = useTheme();
  /** Counted once per content array, not on every read or frame. */
  const counts = createMemo(() => ({
    ...diffCounts(props.diffs),
    any: props.diffs.some((c) => c.type === "diff"),
  }));
  const ticks = () => diffBar(counts().added, counts().removed);
  return (
    <Switch>
      <Match when={props.status === "in_progress" || props.status === "pending"}>
        <Span fg={t.muted}>{props.elapsed ? `  ${props.elapsed}` : ""}</Span>
      </Match>
      <Match when={props.status === "failed"}>
        <Span fg={t.danger}>{"  failed"}</Span>
      </Match>
      <Match when={counts().any}>
        <Span fg={t.ok}>{`  ${ticks().added}`}</Span>
        <Span fg={t.danger}>{ticks().removed}</Span>
        <Span fg={t.ok}>{` +${counts().added}`}</Span>
        <Span fg={t.danger}>{` \u2212${counts().removed}`}</Span>
      </Match>
    </Switch>
  );
}

function ToolBody(props: { content: ToolContent; syntax: SyntaxStyle }) {
  const t = useTheme();
  const { show, lines, patch } = useDisplay();
  return (
    <Switch>
      <Match when={props.content.type === "diff" ? props.content : undefined}>
        {(d: Accessor<Extract<ToolContent, { type: "diff" }>>) => (
          <diff
            // Built from the real text, then masked: line numbers and hunks stay true.
            diff={patch(createTwoFilesPatch(d().path, d().path, d().oldText ?? "", d().newText))}
            view="unified"
            syntaxStyle={props.syntax}
            fg={t.fg}
            showLineNumbers
            wrapMode="none"
          />
        )}
      </Match>
      <Match when={props.content.type === "text" ? props.content : undefined}>
        {(c: Accessor<Extract<ToolContent, { type: "text" }>>) => (
          <text fg={t.muted}>{lines(c().text)}</text>
        )}
      </Match>
      <Match when={props.content.type === "other" ? props.content : undefined}>
        {(c: Accessor<Extract<ToolContent, { type: "other" }>>) => (
          <text fg={t.subtle}>{show(c().summary)}</text>
        )}
      </Match>
    </Switch>
  );
}
