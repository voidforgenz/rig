/** The offer to carry on in a fresh session once a task list is done. */
import { batch, createEffect, createSignal, Show, untrack } from "solid-js";
import type { FreshStartState } from "../../state/fresh-start.ts";
import type { RigWindow } from "../model/docked.ts";
import { useDisplay } from "../redact-context.ts";
import type { Shell } from "../shell.ts";
import { MARK, NEST } from "../theme/spacing.ts";
import { useTheme } from "../theme/theme-context.ts";
import { Docked, hints } from "./docked-window.tsx";
import { handoffWindow } from "./handoff.tsx";

/** The fresh-start offer: the question, then the starter prompt once written. */
export function FreshStartBody(props: { draft: string | undefined }) {
  const t = useTheme();
  const { show } = useDisplay();
  return (
    <box flexDirection="column" marginBottom={1} paddingLeft={MARK}>
      <text fg={t.fg}>{"Task list done. Continue in a fresh context?"}</text>
      <Show
        when={props.draft !== undefined}
        fallback={
          <text fg={t.muted} marginTop={1}>
            {"Writing starter prompt…"}
          </text>
        }
      >
        <text fg={t.subtle} marginTop={1}>
          {"Starter prompt"}
        </text>
        <box paddingLeft={NEST} maxHeight={10} overflow="hidden">
          <text fg={t.fg} wrapMode="word">
            {show(props.draft ?? "")}
          </text>
        </box>
      </Show>
    </box>
  );
}

/** Shows the active tab's offer, when no request and no other window is docked. */
export function offerFreshStart(shell: Shell): void {
  const { actions, active, docked } = shell;
  /** The offer the user answered; it stays shut until the tab's log says so too. */
  let answered: FreshStartState | undefined;
  /** The window open now, whose tab it is for, and whether y came before the draft was ready. */
  let shown: { window: RigWindow; tabId: string; accepted: () => boolean } | undefined;
  const offer = () => {
    const fs = active.view().freshStart();
    return (fs.phase === "offered" || fs.phase === "drafted") && fs !== answered ? fs : undefined;
  };
  /** Answers the offer: the window shuts now (or gives way to `next`), the tab's offer is closed. */
  const answer = (next?: () => RigWindow) => {
    answered = active.view().freshStart();
    batch(() => {
      if (next) docked.open(next());
      else docked.close();
      actions.closeFreshStart();
    });
  };
  const accept = (draft: string) => {
    answer();
    actions.continueWith(draft);
  };

  const open = (tabId: string) => {
    const [accepted, setAccepted] = createSignal(false);
    const draft = () => offer()?.draft;
    const keys = () => {
      if (draft() !== undefined) return "y yes · n no · e edit";
      return accepted() ? "starting once written · n no" : "y yes · n no";
    };
    const window: RigWindow = {
      kind: "freshStart",
      onEscape() {
        answer();
        return true;
      },
      onKey(key) {
        const text = draft();
        if (key.sequence === "y") {
          if (text !== undefined) accept(text);
          else setAccepted(true);
        } else if (key.sequence === "n") answer();
        else if (key.sequence === "e" && text !== undefined) {
          answer(() => handoffWindow(shell, text));
        }
      },
      view: () => (
        <Docked
          shell={shell}
          title="fresh start"
          chip="✓"
          tint="ok"
          footer={docked.focused() ? keys() : hints(shell)}
        >
          <FreshStartBody draft={draft()} />
        </Docked>
      ),
    };
    shown = { window, tabId, accepted };
    docked.dock(window);
    // Like a request, it takes focus only when the user isn't typing.
    if (shell.inputEmpty()) docked.focus();
  };

  createEffect(() => {
    const now = offer();
    const tabId = active.tabs.active()?.id;
    const window = docked.window();
    const blocked = active.firstRequest() !== undefined;
    const mine = window !== undefined && window === shown?.window ? shown : undefined;
    const accepted = mine?.accepted() ?? false;
    untrack(() => {
      if (mine) {
        if (!now || blocked || mine.tabId !== tabId) docked.close();
        else if (accepted && now.draft !== undefined) accept(now.draft);
      } else if (!window && now && !blocked && tabId !== undefined) open(tabId);
    });
  });
}
