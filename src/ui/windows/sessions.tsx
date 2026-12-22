/** Ctrl+N: a new tab, a new local tab, or a past session. */
import { batch, createSignal } from "solid-js";
import type { SessionSummary } from "../../state/events.ts";
import { ago } from "../../text/format.ts";
import type { RigWindow } from "../model/docked.ts";
import { listKeys } from "../model/list-keys.ts";
import type { Shell } from "../shell.ts";
import { Docked, hints } from "./docked-window.tsx";
import { ListBody, type ListRow } from "./list.tsx";
import { localModelWindow } from "./local-model.tsx";

export function sessionsWindow(shell: Shell): RigWindow {
  const { actions, active, docked } = shell;
  const [cursor, setCursor] = createSignal(0);
  const [items, setItems] = createSignal<SessionSummary[]>();
  const [error, setError] = createSignal<string>();
  actions
    .listSessions()
    .then((sessions) => {
      // An untitled session is labelled by its id's start, so the ids are masked too.
      shell.redaction.learn({ sessionIds: sessions.map((s) => s.sessionId) });
      setItems(sessions);
    })
    .catch((failure: unknown) =>
      batch(() => {
        setItems([]);
        setError(failure instanceof Error ? failure.message : String(failure));
      }),
    );
  const rows = (): ListRow[] => [
    { label: "New session" },
    { label: "New local session" },
    ...(items() ?? []).map((s) => {
      const open = active.tabs.tabOfSession(s.sessionId) !== undefined;
      const when = ago(s.updatedAt, shell.clock());
      return {
        label: s.title ?? s.sessionId.slice(0, 8),
        detail: [when, open ? "open" : undefined].filter(Boolean).join(" · "),
        marked: open,
      };
    }),
  ];
  const choose = () => {
    if (cursor() === 1) return docked.open(localModelWindow(shell, "open"));
    docked.close();
    const chosen = cursor() === 0 ? undefined : items()?.[cursor() - 2];
    if (chosen) actions.resume(chosen.sessionId);
    else actions.newTab();
  };
  return {
    kind: "sessions",
    onKey(key) {
      if (listKeys(key, rows().length, cursor(), setCursor)) return;
      if (key.name === "return") choose();
    },
    view: () => (
      <Docked shell={shell} title="new tab" footer={hints(shell, "↑↓ move · enter open")}>
        <ListBody
          rows={rows()}
          cursor={cursor()}
          note={error() ?? (items() === undefined ? "Loading past sessions…" : undefined)}
          onPick={(row) => {
            setCursor(row);
            docked.focus();
            choose();
          }}
        />
      </Docked>
    ),
  };
}
