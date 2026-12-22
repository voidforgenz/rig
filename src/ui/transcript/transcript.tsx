/** The chat's rows in order: tool calls fold into groups, and new rows flash as they arrive. */
import type { ScrollBoxRenderable } from "@opentui/core";
import { type Accessor, createMemo, Index, type JSX, Show } from "solid-js";
import { groupTools, type ToolGroup } from "../../state/tool-groups.ts";
import type { TranscriptItem } from "../../state/transcript.ts";
import { useDisplay } from "../redact-context.ts";
import { arrivalBand } from "../theme/motion.ts";
import { scrollbarStyle } from "../theme/scrollbar.ts";
import { useTheme } from "../theme/theme-context.ts";
import { GroupRow } from "./group-row.tsx";
import { mergedAway } from "./permissions.ts";
import { isBubble } from "./prose.ts";
import type { Kind, RowProps, TranscriptViewProps } from "./row.ts";
import { groupRowKey, rowId } from "./row-ids.ts";
import { ROWS } from "./rows/index.ts";
import { shownLabel } from "./tool-label.ts";
import { Typing } from "./typing.tsx";

/** Scrolling transcript: sticks to the bottom, culls off-screen rows, one blank row below. */
export function Transcript(
  props: TranscriptViewProps & {
    ref?: (box: ScrollBoxRenderable) => void;
    /** The view left its end (true) or came back to it (false). */
    onAway?(away: boolean): void;
    /** Claude's typing dots show under the last row. */
    typing?: boolean;
  },
) {
  const t = useTheme();
  let box: ScrollBoxRenderable | undefined;
  const moved = (position: number) => {
    const bar = box?.verticalScrollBar;
    if (bar) props.onAway?.(position + bar.viewportSize < bar.scrollSize);
  };
  return (
    <scrollbox
      id="transcript"
      ref={(r) => {
        box = r;
        props.ref?.(r);
      }}
      verticalScrollbarOptions={{ ...scrollbarStyle(t), onChange: moved }}
      flexGrow={1}
      // A click in the chat leaves the keys in the input.
      focusable={false}
      stickyScroll
      stickyStart="bottom"
      viewportCulling
      paddingTop={1}
      marginBottom={1}
    >
      <TranscriptItems {...props} />
      <Show when={props.typing}>
        <Typing tick={props.tick} motion={props.motion ?? false} />
      </Show>
    </scrollbox>
  );
}

/** The rows alone, also used by the peek overlay. */
export function TranscriptItems(props: TranscriptViewProps) {
  const t = useTheme();
  const display = useDisplay();
  const items = () => props.transcript.items;
  const toolAt = (key: string) => {
    const at = props.transcript.index[key];
    const item = at === undefined ? undefined : items()[at];
    return item?.kind === "tool" ? item : undefined;
  };
  /** Each group by its key, with the tools that fold and the one still running. */
  const folds = createMemo(() => {
    const { groups, groupOf } = groupTools(props.transcript);
    const byKey = new Map<string, { group: ToolGroup; labels: string[]; current?: string }>();
    for (const group of groups) {
      const tools = group.members.flatMap((m) => {
        const tool = group.attention.includes(m) ? undefined : toolAt(m);
        return tool ? [tool] : [];
      });
      const live = tools.findLast(
        (tool) => tool.status === "in_progress" || tool.status === "pending",
      );
      byKey.set(group.key, {
        group,
        labels: tools.map((tool) => shownLabel(tool, display).name),
        ...(live ? { current: shownLabel(live, display).name } : {}),
      });
    }
    return { byKey, groupOf };
  });
  /**
   * The group a row belongs to while it is folded: not when every group is expanded or this one
   * was opened, and not when a single tool is left to fold (that shows as today's tool row).
   */
  const groupAt = (key: string) => {
    const head = folds().groupOf[key];
    const fold = head === undefined ? undefined : folds().byKey.get(head);
    return fold && !props.expanded && fold.labels.length > 1 ? fold : undefined;
  };
  const opened = (fold: NonNullable<ReturnType<typeof groupAt>>) =>
    props.openRows.has(groupRowKey(fold.group.key));
  const foldedGroup = (key: string) => {
    const fold = groupAt(key);
    return fold && !opened(fold) ? fold : undefined;
  };
  /** Whether each row draws anything: its own row, or its folded group's (not an agent message the tray took whole). */
  const shows = createMemo(() =>
    items().map((it) => {
      const fold = foldedGroup(it.key);
      if (fold?.group.key === it.key) return true;
      const covered = fold !== undefined && !fold.group.attention.includes(it.key);
      if (it.kind === "agent" && !isBubble(it, props.liftedKey)) return false;
      return !(mergedAway(it, props.transcript) || covered);
    }),
  );
  return (
    <Index each={items()}>
      {(item, i) => {
        const fold = () => foldedGroup(item().key);
        /** The group this row heads, folded or opened: its row stays so a second click folds it. */
        const head = () => {
          const group = groupAt(item().key);
          return group?.group.key === item().key ? group : undefined;
        };
        const covered = () => {
          const f = fold();
          return f !== undefined && !f.group.attention.includes(item().key);
        };
        // One blank row between blocks, counting only rows that show; activity rows run together.
        const activity = (it: TranscriptItem) => it.kind === "tool" || it.kind === "thought";
        const gap = () => {
          if (!shows()[i]) return 0;
          const prev = items()[shows().lastIndexOf(true, i - 1)];
          return prev !== undefined && i > 0 && !(activity(item()) && activity(prev)) ? 1 : 0;
        };
        const last = () => i === items().length - 1;
        const hidden = () => mergedAway(item(), props.transcript) || covered();
        // Behind the row, so a row's own band (waiting on you) paints over it.
        const band = () => {
          const at = props.arrivals?.get(item().key);
          const name = props.motion && at !== undefined ? arrivalBand(props.tick - at) : undefined;
          return name && t[name];
        };
        return (
          <box id={rowId(item().key)} marginTop={gap()} flexShrink={0} backgroundColor={band()}>
            {/* The group's row sits first, so a failed or waiting first tool shows under it. */}
            <Show when={head()}>
              {(f: Accessor<NonNullable<ReturnType<typeof head>>>) => (
                <GroupRow
                  open={opened(f())}
                  group={f().group}
                  labels={f().labels}
                  current={f().current}
                  tick={props.tick}
                  motion={props.motion ?? false}
                  now={props.now}
                  onOpen={() => props.onToggleRow?.(groupRowKey(f().group.key))}
                />
              )}
            </Show>
            <Show when={!hidden()}>
              <Row item={item()} {...props} last={last()} />
            </Show>
          </box>
        );
      }}
    </Index>
  );
}

/** One item's row, drawn anew if the item at this place changes kind. */
function Row(props: RowProps<Kind>): JSX.Element {
  const kind = createMemo(() => props.item.kind);
  return (
    <Show when={kind()} keyed>
      {(k: Kind) => {
        const Item = ROWS[k] as (props: RowProps<Kind>) => JSX.Element;
        return <Item {...props} />;
      }}
    </Show>
  );
}
