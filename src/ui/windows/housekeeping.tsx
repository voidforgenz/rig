/**
 * /housekeeping: turn it on, then decide on each memory proposed from a finished session. Nothing
 * reaches Claude's memory without an accept here.
 */
import type { BoxRenderable, ScrollBoxRenderable } from "@opentui/core";
import { type Accessor, createSignal, For, Show } from "solid-js";
import type { HousekeepingState, Proposal } from "../../persist/housekeeping.ts";
import { basename } from "../../platform/paths.ts";
import type { Housekeeping } from "../actions.ts";
import type { RigWindow } from "../model/docked.ts";
import { useDisplay } from "../redact-context.ts";
import type { Shell } from "../shell.ts";
import { Indent } from "../theme/indent.tsx";
import { MARK } from "../theme/spacing.ts";
import { Bold } from "../theme/span.tsx";
import { useTheme } from "../theme/theme-context.ts";
import { Docked, hints } from "./docked-window.tsx";
import { whenLabel } from "./when.ts";

/** A second press this soon was meant for the memory before. */
export const SEEN_MS = 300;

/** Shown before anything is read. It has to stay true: see docs/guide.md, "Housekeeping". */
export const CONSENT = [
  "Rig can suggest things for Claude to remember. It reads what is said in this and your other Rig tabs while this is on, once a session is closed, cleared or handed off.",
  "It sends what you and Claude wrote, short error lines and your list of saved memories to Claude Haiku through your Claude Code. That uses your plan, or your API key. Keys and passwords are removed first where Rig recognises them.",
  "Sessions on a local model are never read. Nothing is saved to Claude's memory until you accept it.",
];

function Consent() {
  const t = useTheme();
  return (
    <For each={CONSENT}>
      {(text) => (
        <text fg={t.fg} wrapMode="word" marginBottom={1}>
          {text}
        </text>
      )}
    </For>
  );
}

function ProposalBody(props: {
  proposal: Proposal;
  now: number;
  height: number;
  scrollRef(box: ScrollBoxRenderable): void;
}) {
  const t = useTheme();
  const { show, lines } = useDisplay();
  // Rows as laid out, wraps included: what doesn't fit must be seen to be cut off.
  const [rows, setRows] = createSignal(1);
  let text: BoxRenderable | undefined;
  const p = () => props.proposal;
  return (
    <>
      <text fg={t.fg} wrapMode="word">
        <Bold fg={t.fg}>{show(p().description)}</Bold>
      </text>
      <scrollbox
        ref={props.scrollRef}
        height={Math.min(rows(), props.height)}
        marginTop={1}
        marginBottom={1}
      >
        <box
          ref={(box: BoxRenderable) => {
            text = box;
          }}
          onSizeChange={() => text && setRows(Math.max(1, text.height))}
        >
          <text fg={t.fg} wrapMode="word">
            {lines(p().body)}
          </text>
        </box>
      </scrollbox>
      <Show when={rows() > props.height}>
        <text fg={t.warn}>{"↑↓ scroll to read all of it"}</text>
      </Show>
      <text fg={t.subtle} wrapMode="word" marginBottom={1}>
        {`${p().type} · ${show(basename(p().project))} · ${show(`${p().name}.md`)} · ${whenLabel(p().at, props.now)}`}
      </text>
    </>
  );
}

/** Why there is nothing to decide, or why nothing more will come. */
function statusText(state: HousekeepingState): string | undefined {
  if (state.paused) return state.problem ? `It stopped: ${state.problem}` : "Paused.";
  if (state.waiting.length === 0) {
    return state.note ?? "Nothing to review. Rig looks at a session after you finish it.";
  }
  return state.full ? "Rig reads nothing more until you decide on some of these." : undefined;
}

export function openHousekeeping(shell: Shell): void {
  const { housekeeping, docked, actions } = shell;
  if (!housekeeping) {
    actions.notice("Housekeeping needs Claude Code, and Rig has none here.");
    return;
  }
  housekeeping.refresh();
  docked.open(housekeepingWindow(shell, housekeeping));
}

function housekeepingWindow(shell: Shell, housekeeping: Housekeeping): RigWindow {
  const { docked } = shell;
  const { state } = housekeeping;
  const [error, setError] = createSignal<string>();
  let body: ScrollBoxRenderable | undefined;
  /** The one on screen, and since when. It stays until decided, whatever another window adds. */
  let seen: { id: string; at: number } | undefined;
  const current = () => state().waiting.find((p) => p.id === seen?.id) ?? state().waiting[0];
  /** Decides on the memory on screen, once it has been there long enough to be seen. */
  const decide = (change: (id: string) => void) => {
    const id = current()?.id;
    if (id === undefined || id !== seen?.id || performance.now() - seen.at < SEEN_MS) return;
    run(() => change(id));
  };
  /** Runs one change; what went wrong stays on screen until the next key. */
  const run = (change: () => void) => {
    try {
      change();
      body?.scrollTo(0);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const footer = () => {
    if (!docked.focused()) return hints(shell);
    if (!state().on) return "y turn on · esc not now";
    return [
      current() ? "a accept · r reject" : undefined,
      state().undoable ? "u undo accept" : undefined,
      state().paused ? "p resume" : "p pause",
      "o turn off",
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const detail = () => {
    const { on, waiting, monthUsd } = state();
    if (!on) return "off";
    return [
      waiting.length > 0 ? `${waiting.length} to review` : undefined,
      `about $${monthUsd.toFixed(2)} this month`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return {
    kind: "housekeeping",
    onKey(key) {
      if (key.repeated && key.name !== "up" && key.name !== "down") return;
      setError(undefined);
      const { on, undoable, paused } = state();
      if (key.name === "up" || key.name === "down") body?.scrollBy(key.name === "up" ? -1 : 1);
      else if (!on) {
        if (key.sequence === "y") run(housekeeping.turnOn);
      } else if (key.sequence === "a") decide(housekeeping.accept);
      else if (key.sequence === "r") decide(housekeeping.reject);
      else if (key.sequence === "u" && undoable) run(housekeeping.undo);
      else if (key.sequence === "p") run(() => housekeeping.pause(!paused));
      else if (key.sequence === "o") run(housekeeping.turnOff);
    },
    view: () => {
      const t = useTheme();
      const { show } = useDisplay();
      return (
        <Docked shell={shell} title="housekeeping" detail={detail()} footer={footer()}>
          <Indent>
            <box flexDirection="column" paddingRight={MARK}>
              <Show when={state().on} fallback={<Consent />}>
                <Show when={current()} keyed>
                  {(proposal: Proposal) => {
                    if (seen?.id !== proposal.id) {
                      seen = { id: proposal.id, at: performance.now() };
                    }
                    return (
                      <ProposalBody
                        proposal={proposal}
                        now={shell.clock()}
                        height={shell.bodyRows()}
                        scrollRef={(box) => {
                          body = box;
                        }}
                      />
                    );
                  }}
                </Show>
                <Show when={statusText(state())}>
                  {(text: Accessor<string>) => (
                    <text fg={state().problem ? t.warn : t.muted} wrapMode="word" marginBottom={1}>
                      {text()}
                    </text>
                  )}
                </Show>
              </Show>
              <Show when={state().on && state().undoable}>
                {(name: Accessor<string>) => (
                  <text fg={t.muted} wrapMode="word" marginBottom={1}>
                    {`Saved ${show(`${name()}.md`)}. Press u to take it back.`}
                  </text>
                )}
              </Show>
              <Show when={error()}>
                {(text: Accessor<string>) => (
                  <text fg={t.warn} wrapMode="word" marginBottom={1}>
                    {`That didn't work: ${text()}.`}
                  </text>
                )}
              </Show>
            </box>
          </Indent>
        </Docked>
      );
    },
  };
}
