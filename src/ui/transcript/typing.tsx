/** Claude's typing sign at the end of the chat: three dots lighting up in turn while it works. */
import { For } from "solid-js";
import type { TranscriptState } from "../../state/transcript.ts";
import { typingDots } from "../theme/motion.ts";
import { GUTTER } from "../theme/spacing.ts";
import { Span } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { isBubble } from "./prose.ts";

/** Whether a row of the running turn has its own spinner: a tool still going, or a live thought. */
function hasSpinner(tr: TranscriptState): boolean {
  const start = tr.turnKey === undefined ? 0 : (tr.index[tr.turnKey] ?? 0);
  return tr.items.slice(start).some((it) => {
    if (it.kind === "tool") return it.status === "in_progress" || it.status === "pending";
    const span = it.kind === "thought" ? tr.times[it.key] : undefined;
    return span !== undefined && span.endedAt === undefined;
  });
}

/**
 * Whether the dots show: while Claude works on something the chat will show, except when its reply
 * is already streaming in, a row has its own spinner, or it waits on you.
 */
export function isTyping(
  tr: TranscriptState,
  turn: { busy: boolean; waiting: boolean; liftedKey: string | undefined },
): boolean {
  if (!turn.busy || turn.waiting || tr.hiding || hasSpinner(tr)) return false;
  const last = tr.items.at(-1);
  return !(last?.kind === "agent" && isBubble(last, turn.liftedKey));
}

export function Typing(props: { tick: number; motion: boolean }) {
  const t = useTheme();
  return (
    <box marginTop={1} flexShrink={0} paddingX={GUTTER}>
      <text wrapMode="none">
        <For each={typingDots(t, t.claude, props.tick, props.motion)}>
          {(dot) => <Span fg={dot.fg}>{dot.text}</Span>}
        </For>
      </text>
    </box>
  );
}
