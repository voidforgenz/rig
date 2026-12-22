/** Bubbles: your prompts, and Claude's prose. */

import { RGBA } from "@opentui/core";
import { useRenderer } from "@opentui/solid";
import { type Accessor, Show } from "solid-js";
import type { ImageRef } from "../../../state/events.ts";
import { isUnread } from "../../../state/transcript.ts";
import { sanitize, toPlainText } from "../../../text/sanitize.ts";
import { ImageChips, sizeLabel } from "../../input/attachments.tsx";
import { sendable } from "../../model/unread.ts";
import { useDisplay } from "../../redact-context.ts";
import { useHover } from "../../theme/hover.ts";
import { revealed } from "../../theme/motion.ts";
import { useTheme } from "../../theme/theme-context.ts";
import { ActivitySpans, activityWidth } from "../activity.tsx";
import { Bubble } from "../bubble.tsx";
import { isOpenable, linkUnder, shownLinks } from "../links.ts";
import { isBubble, longestLine, proseOf, timeOf } from "../prose.ts";
import type { RowProps, UnreadButtons } from "../row.ts";

const QUEUED_NOTE = "queued · sends when the session starts";

export function UserRow(props: RowProps<"user">) {
  const t = useTheme();
  const { markdown } = useDisplay();
  const time = () => timeOf(props.transcript, props.item.key, props.liftedKey);
  const receipt = () => {
    const times = props.transcript.times[props.item.key];
    return times?.sent ? (times.readAt === undefined ? "sent" : "read") : undefined;
  };
  return (
    <Bubble
      side="you"
      fit={Math.max(
        longestLine(markdown(props.item.text)),
        props.item.queued ? QUEUED_NOTE.length : 0,
        ...(props.item.images ?? []).map(
          (image) => Bun.stringWidth(`▣ ${image.name} · ${sizeLabel(image)}`) + 2,
        ),
      )}
      time={time()}
      receipt={receipt()}
      reaction={props.item.reaction}
      buttons={
        <Show when={props.unread && isUnread(props.transcript, props.item.key) && props.unread}>
          {(unread: Accessor<UnreadButtons>) => (
            <Buttons
              buttons={unread()}
              itemKey={props.item.key}
              sends={sendable(props.transcript).at(-1) === props.item.key}
            />
          )}
        </Show>
      }
      muted={props.item.queued}
    >
      <text fg={props.item.queued ? t.muted : t.fg}>{markdown(props.item.text)}</text>
      <Show when={props.item.queued}>
        <text fg={t.subtle}>{QUEUED_NOTE}</text>
      </Show>
      <Show when={props.item.images}>
        {(images: Accessor<ImageRef[]>) => (
          <ImageChips images={images()} onOpen={(index) => props.onOpenImage?.(images(), index)} />
        )}
      </Show>
    </Bubble>
  );
}

/** ` · send now · edit · cancel`: each a click. Send now takes them all, so only the last has it. */
function Buttons(props: { buttons: UnreadButtons; itemKey: string; sends: boolean }) {
  return (
    <>
      <Show when={props.sends}>
        <Button label="send now" onPress={() => props.buttons.sendNow()} />
      </Show>
      <Button label="edit" onPress={() => props.buttons.edit(props.itemKey)} />
      <Button label="cancel" onPress={() => props.buttons.cancel(props.itemKey)} />
    </>
  );
}

function Button(props: { label: string; onPress(): void }) {
  const t = useTheme();
  const hover = useHover();
  return (
    <>
      <text wrapMode="none" fg={t.subtle}>
        {" · "}
      </text>
      <box onMouseDown={() => props.onPress()} {...hover.handlers}>
        <text wrapMode="none" fg={hover.hovered() ? t.accent : t.muted}>
          {props.label}
        </text>
      </box>
    </>
  );
}

/** Nothing when the tray took the whole message. */
export function AgentRow(props: RowProps<"agent">) {
  const t = useTheme();
  const { markdown } = useDisplay();
  const renderer = useRenderer();
  let pressed: { x: number; y: number } | undefined;
  const prose = () => proseOf(props.item, props.liftedKey);
  const shown = () => markdown(prose());
  /** An arrived message types in, 14 cells a frame; all of it shows without motion. */
  const typed = () => {
    const at = props.arrivals?.get(props.item.key);
    return props.motion && at !== undefined
      ? shown().slice(0, revealed(shown().length, props.tick - at))
      : shown();
  };
  const live = () => (props.streaming && props.last ? props.activity : undefined);
  const liveStatus = () => {
    const a = live();
    return a ? <ActivitySpans {...a} /> : undefined;
  };
  const liveWidth = () => {
    const a = live();
    return a ? activityWidth(a) : undefined;
  };
  return (
    <Show when={isBubble(props.item, props.liftedKey)}>
      <Bubble
        side="claude"
        fit={longestLine(shown())}
        time={timeOf(props.transcript, props.item.key, props.liftedKey)}
        streaming={props.streaming && props.last}
        status={liveStatus()}
        statusWidth={liveWidth()}
        onMouseDown={(e) => {
          pressed = { x: e.x, y: e.y };
        }}
        onMouseDrag={() => {
          pressed = undefined;
        }}
        onMouseUp={(e, inside) => {
          // Only a click opens a link: a drag is a selection.
          const at = pressed;
          pressed = undefined;
          if (at?.x !== e.x || at.y !== e.y) return;
          const link = RGBA.fromHex(t.danger);
          const url = linkUnder(
            renderer.currentRenderBuffer.getSpanLines().map((line) => line.spans),
            e.x,
            e.y,
            (span) => span.fg.equals(link),
            shownLinks(shown(), toPlainText(sanitize(prose()))),
            inside,
          );
          if (url !== undefined && isOpenable(url)) props.onOpenUrl?.(url);
        }}
      >
        <markdown
          content={typed()}
          syntaxStyle={props.syntax}
          fg={t.fg}
          tableOptions={{ style: "grid" }}
          streaming={(props.streaming && props.last) || typed().length < shown().length}
        />
      </Bubble>
    </Show>
  );
}
