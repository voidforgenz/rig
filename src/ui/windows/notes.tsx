/** /notes: this project's notes, edited in place. */
import type { TextareaRenderable } from "@opentui/core";
import { createEffect, createSignal } from "solid-js";
import type { Notes } from "../../state/notes.ts";
import type { RigWindow } from "../model/docked.ts";
import type { Shell } from "../shell.ts";
import { MARK } from "../theme/spacing.ts";
import { useTheme } from "../theme/theme-context.ts";
import { Docked, hints } from "./docked-window.tsx";

/** The /notes editor: plain text editing, enter is a newline; Rig handles ctrl+s and esc. */
export function NotesBody(props: { text: string; ref(textarea: TextareaRenderable): void }) {
  const t = useTheme();
  return (
    <box flexDirection="column" marginBottom={1} paddingLeft={MARK}>
      <text fg={t.subtle}>
        {"Where things stand. Claude reads this at the start of each session."}
      </text>
      <textarea
        ref={props.ref}
        marginTop={1}
        minHeight={3}
        maxHeight={15}
        initialValue={props.text}
        textColor={t.fg}
        focusedTextColor={t.fg}
        backgroundColor={t.raised}
        focusedBackgroundColor={t.raised}
        cursorColor={t.accent}
        wrapMode="word"
      />
    </box>
  );
}

interface NotesState {
  /** The notes the window was opened on, or reloaded from. */
  base: Notes;
  /** Arms the second esc (discard) or the second ctrl+s (overwrite a change on disk). */
  warn?: "unsaved" | "overwrite" | undefined;
}

/** Opens the editor, or goes back to the open one: a new window would drop its unsaved text. */
export function openNotes(shell: Shell): void {
  if (shell.docked.window()?.kind === "notes") shell.docked.focus();
  else shell.docked.open(notesWindow(shell));
}

function notesWindow(shell: Shell): RigWindow {
  const { actions, docked } = shell;
  const [state, setState] = createSignal<NotesState>({ base: shell.notes() });
  let area: TextareaRenderable | undefined;
  const typed = () => area?.plainText ?? state().base.text;
  /** The file changed (Claude, another editor) since the window opened on it. */
  const changed = () => {
    const [now, { base }] = [shell.notes(), state()];
    return now.text !== base.text || now.editedAt !== base.editedAt;
  };
  const footer = () => {
    if (state().warn === "unsaved") return "unsaved · esc again to discard · ctrl+s save";
    if (!changed()) return "ctrl+s save";
    return state().warn === "overwrite"
      ? "notes changed on disk · ctrl+s again to overwrite · ctrl+r load theirs"
      : "notes changed on disk · ctrl+r load theirs";
  };
  return {
    kind: "notes",
    typing: true,
    onKey(key) {
      if (key.ctrl && key.name === "s") {
        key.preventDefault();
        if (changed() && state().warn !== "overwrite") {
          setState((s) => ({ ...s, warn: "overwrite" }));
          return;
        }
        actions.saveNotes(typed());
        docked.close();
      } else if (key.ctrl && key.name === "r") {
        key.preventDefault();
        const base = shell.notes();
        area?.setText(base.text);
        setState({ base });
      } else if (state().warn) setState((s) => ({ ...s, warn: undefined }));
    },
    onEscape() {
      if (typed() === state().base.text || state().warn === "unsaved") return false;
      setState((s) => ({ ...s, warn: "unsaved" }));
      return true;
    },
    view: () => {
      createEffect(() => {
        state();
        if (!docked.focused()) return;
        area?.focus();
        area?.gotoBufferEnd();
      });
      return (
        <Docked
          shell={shell}
          title="project notes"
          footer={docked.focused() ? footer() : hints(shell)}
        >
          <NotesBody
            text={state().base.text}
            ref={(r) => {
              area = r;
            }}
          />
        </Docked>
      );
    },
  };
}
