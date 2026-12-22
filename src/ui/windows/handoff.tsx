/** /handoff: a starter prompt to edit, then a fresh session that opens with it. */
import type { TextareaRenderable } from "@opentui/core";
import { createEffect, createSignal, Show } from "solid-js";
import { NEWLINE_BINDINGS } from "../input/input-block.tsx";
import type { RigWindow } from "../model/docked.ts";
import type { Shell } from "../shell.ts";
import { MARK } from "../theme/spacing.ts";
import { useTheme } from "../theme/theme-context.ts";
import { Docked, hints } from "./docked-window.tsx";

export function HandoffBody(props: {
  draft: string | undefined;
  onSubmit(text: string): void;
  ref(textarea: TextareaRenderable): void;
}) {
  const t = useTheme();
  let area: TextareaRenderable | undefined;
  return (
    <box flexDirection="column" marginBottom={1} paddingLeft={MARK}>
      <Show
        when={props.draft !== undefined}
        fallback={<text fg={t.muted}>{"Asking this session for a starter prompt…"}</text>}
      >
        <text fg={t.subtle}>
          {"Edit the starter prompt. Nothing is sent until you press enter."}
        </text>
        <textarea
          ref={(r: TextareaRenderable) => {
            area = r;
            props.ref(r);
          }}
          marginTop={1}
          minHeight={1}
          maxHeight={10}
          initialValue={props.draft ?? ""}
          textColor={t.fg}
          focusedTextColor={t.fg}
          backgroundColor={t.raised}
          focusedBackgroundColor={t.raised}
          cursorColor={t.accent}
          wrapMode="word"
          keyBindings={NEWLINE_BINDINGS}
          onSubmit={() => {
            if (area) props.onSubmit(area.plainText);
          }}
        />
      </Show>
    </box>
  );
}

/** `written` is a starter prompt already in hand; without one, this session is asked for it. */
export function handoffWindow(shell: Shell, written?: string): RigWindow {
  const { actions, docked } = shell;
  const [draft, setDraft] = createSignal(written);
  let area: TextareaRenderable | undefined;
  const window: RigWindow = {
    kind: "handoff",
    typing: true,
    onKey: () => {}, // the text area has the keys
    view: () => {
      createEffect(() => {
        if (draft() === undefined) return;
        area?.focus();
        area?.gotoBufferEnd();
      });
      return (
        <Docked
          shell={shell}
          title="handoff"
          detail="clear and continue"
          footer={
            draft() === undefined
              ? hints(shell, "drafting…")
              : "enter open new session with this · shift+enter newline · esc discard"
          }
        >
          <HandoffBody
            draft={draft()}
            ref={(r) => {
              area = r;
            }}
            onSubmit={(text) => {
              if (text.trim() === "") return;
              docked.close();
              actions.continueWith(text);
            }}
          />
        </Docked>
      );
    },
  };
  if (written === undefined) {
    actions
      .handoffDraft()
      .then((text) => setDraft(text))
      .catch(() => {
        if (docked.window() === window) docked.close();
      });
  }
  return window;
}
