/** Your messages Claude has not read yet: edit, cancel, or have it read them now. */
import { isUnread, type TranscriptState } from "../../state/transcript.ts";
import type { Draft, SessionActions } from "../actions.ts";
import type { ActiveSession } from "./active-session.ts";
import type { Attachments } from "./attachments.ts";
import type { Prompt } from "./prompt.ts";

const TOO_LATE = "Claude has already read that message.";

export interface Unread {
  /** The newest message that can still be taken back. */
  newest(): string | undefined;
  /** Takes it back into the input, ahead of what is typed there. */
  edit(key: string): void;
  cancel(key: string): void;
  /**
   * Claude reads every unread message and the draft at once. Between turns it just sends the draft.
   * A command can't join a running turn, so it waits for the turn to end.
   */
  sendNow(): void;
}

const isCommand = (text: string) => text.trimStart().startsWith("/");

/** The rows send now takes: unread, and not a command. */
export function sendable(tr: TranscriptState): string[] {
  return tr.items.flatMap((item) =>
    item.kind === "user" && !item.queued && isUnread(tr, item.key) && !isCommand(item.text)
      ? [item.key]
      : [],
  );
}

export function createUnread(opts: {
  active: ActiveSession;
  actions: Pick<SessionActions, "takeBack" | "sendNow" | "notice">;
  prompt: Prompt;
  attachments: Attachments;
  /** Puts the keys in the input. */
  focusInput(): void;
  /** A message is on its way. */
  onSend(): void;
}): Unread {
  const { active, actions, prompt, attachments } = opts;
  const transcript = () => active.view().transcript();
  const putBack = (draft: Draft) => {
    prompt.putBack(draft.text);
    attachments.putBack(draft.images);
    opts.focusInput();
  };
  return {
    newest() {
      const tr = transcript();
      return tr.items.findLast((item) => isUnread(tr, item.key))?.key;
    },
    edit: (key) =>
      void actions.takeBack(key).then((draft) => {
        if (draft) putBack(draft);
        else actions.notice(TOO_LATE);
      }),
    cancel: (key) =>
      void actions.takeBack(key).then((draft) => {
        if (!draft) actions.notice(TOO_LATE);
      }),
    sendNow() {
      const keys = sendable(transcript());
      const typed = prompt.typed();
      const command = isCommand(typed);
      if (!active.busy() || command) prompt.submit(typed);
      if (!active.busy()) return;
      const draft: Draft = command
        ? { text: "", images: [] }
        : { text: prompt.take(), images: attachments.take() };
      if (keys.length === 0 && draft.text.trim() === "" && draft.images.length === 0) return;
      opts.onSend();
      actions
        .sendNow(keys, draft)
        .catch(() => draft)
        .then((unsent) => {
          if (!unsent) return;
          putBack(unsent);
          actions.notice("Couldn't send that now. It is back in the input.");
        });
    },
  };
}
