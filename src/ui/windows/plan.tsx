/** The plan window's body: Claude's plan, and the ways to answer it. */
import type { ScrollBoxRenderable, SyntaxStyle } from "@opentui/core";
import { For } from "solid-js";
import type { TranscriptItem } from "../../state/transcript.ts";
import { useDisplay } from "../redact-context.ts";
import { useHover } from "../theme/hover.ts";
import { Indent } from "../theme/indent.tsx";
import { useTheme } from "../theme/theme-context.ts";

export function PlanBody(props: {
  item: Extract<TranscriptItem, { kind: "permission" }>;
  syntax: SyntaxStyle;
  height: number;
  scrollRef(box: ScrollBoxRenderable): void;
  onPick?(optionId: string): void;
}) {
  const t = useTheme();
  const { show, markdown } = useDisplay();
  const text = () =>
    markdown(props.item.content.flatMap((c) => (c.type === "text" ? [c.text] : [])).join("\n\n"));
  return (
    <Indent>
      <scrollbox ref={props.scrollRef} height={props.height} marginTop={1}>
        <markdown content={text()} syntaxStyle={props.syntax} />
      </scrollbox>
      <box flexDirection="column" marginTop={1} marginBottom={1}>
        <For each={props.item.options}>
          {(option, i) => {
            const hover = useHover();
            return (
              <text
                fg={option.kind.startsWith("allow") ? t.accent : t.muted}
                bg={hover.hovered() ? t.hover : undefined}
                wrapMode="none"
                truncate
                onMouseDown={() => props.onPick?.(option.optionId)}
                {...hover.handlers}
              >
                {`[${i() + 1}] ${show(option.name)}`}
              </text>
            );
          }}
        </For>
      </box>
    </Indent>
  );
}
